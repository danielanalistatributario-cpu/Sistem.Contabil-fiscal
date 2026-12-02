// Relatório por CST (PIS/COFINS) a partir do SPED — Excel e PDF.
//
// Excel (layout do modelo "RELATÓRIO POR CST"): 1ª aba "ICMS-PIS-COFINS" com todas as linhas (18 colunas, filtro,
// cabeçalho congelado e total no rodapé), uma aba "CST nn" por CST PIS encontrado só com as linhas daquele CST
// (mesmo layout, filtro e total) e, no fim, a aba "Resumo por CST". PDF: resumo por CST e, opcionalmente, o
// detalhamento linha a linha de cada CST.
//
// Nada é calculado por estimativa: cada linha é a do SPED (C100/C170, C175 e fretes D100/D101/D105), e os totais
// são somas dessas linhas. Linha sem CST PIS no arquivo vai para o grupo "Sem CST PIS" (não é descartada).

import ExcelJS from 'exceljs';
import { adicionarAbaTributos, COLUNAS_RELATORIO_CST, type ItemTributo } from './analise-fiscal-excel-tributos';
import { gerarPdf, type MetaRelatorio, type TabelaPdf } from './efd-icms/exportar';
import { brl } from './efd-icms/rotulos';

// Tabela 4.3.3 do SPED (Código de Situação Tributária – PIS/COFINS)
export const DESCRICAO_CST: Record<string, string> = {
  '01': 'Operação tributável com alíquota básica',
  '02': 'Operação tributável com alíquota diferenciada',
  '03': 'Operação tributável com alíquota por unidade de medida de produto',
  '04': 'Operação tributável monofásica — revenda a alíquota zero',
  '05': 'Operação tributável por substituição tributária',
  '06': 'Operação tributável a alíquota zero',
  '07': 'Operação isenta da contribuição',
  '08': 'Operação sem incidência da contribuição',
  '09': 'Operação com suspensão da contribuição',
  '49': 'Outras operações de saída',
  '50': 'Direito a crédito — receita tributada no mercado interno',
  '51': 'Direito a crédito — receita não tributada no mercado interno',
  '52': 'Direito a crédito — receita de exportação',
  '53': 'Direito a crédito — receitas tributadas e não tributadas no mercado interno',
  '54': 'Direito a crédito — receitas tributadas no mercado interno e de exportação',
  '55': 'Direito a crédito — receitas não tributadas no mercado interno e de exportação',
  '56': 'Direito a crédito — receitas tributadas, não tributadas e de exportação',
  '60': 'Crédito presumido — receita tributada no mercado interno',
  '61': 'Crédito presumido — receita não tributada no mercado interno',
  '62': 'Crédito presumido — receita de exportação',
  '63': 'Crédito presumido — receitas tributadas e não tributadas no mercado interno',
  '64': 'Crédito presumido — receitas tributadas no mercado interno e de exportação',
  '65': 'Crédito presumido — receitas não tributadas no mercado interno e de exportação',
  '66': 'Crédito presumido — receitas tributadas, não tributadas e de exportação',
  '67': 'Crédito presumido — outras operações',
  '70': 'Operação de aquisição sem direito a crédito',
  '71': 'Operação de aquisição com isenção',
  '72': 'Operação de aquisição com suspensão',
  '73': 'Operação de aquisição a alíquota zero',
  '74': 'Operação de aquisição sem incidência da contribuição',
  '75': 'Operação de aquisição por substituição tributária',
  '98': 'Outras operações de entrada',
  '99': 'Outras operações',
};

export const SEM_CST = 'Sem CST PIS';

const cstDe = (i: ItemTributo): string => (i.cstPis || '').trim();
const rotuloCst = (cst: string): string => cst || SEM_CST;
const r2 = (n: number) => Math.round(n * 100) / 100;

// ---------------------------------------------------------------------
// Empresas (estabelecimentos) do arquivo — registro 0140 do EFD Contribuições
// ---------------------------------------------------------------------

export type Estabelecimento = { codigo: string; nome: string; cnpj: string; uf: string; ie: string };

const soDigitos = (s: string | null | undefined) => (s || '').replace(/\D/g, '');

// |0140|COD_EST|NOME|CNPJ|UF|IE|COD_MUN|IM|SUFRAMA|
export function lerEstabelecimentos(texto: string): Estabelecimento[] {
  const out: Estabelecimento[] = [];
  for (const linha of texto.split(/\r?\n/)) {
    if (!linha.startsWith('|0140|')) continue;
    const c = linha.split('|');
    out.push({ codigo: c[2] || '', nome: c[3] || '', cnpj: soDigitos(c[4]), uf: c[5] || '', ie: c[6] || '' });
  }
  return out;
}

// "Matriz" para o CNPJ de ordem 0001; as demais, "Filial 0004"
export const tipoEstabelecimento = (e: Estabelecimento): string => (e.cnpj.slice(8, 12) === '0001' ? 'Matriz' : `Filial ${e.cnpj.slice(8, 12)}`);

export type GrupoEmpresa = { empresa: Estabelecimento; itens: ItemTributo[] };

// Separa as linhas pelo CNPJ do estabelecimento (C010/D010). Linha cujo CNPJ não está no 0140 não é
// descartada: vira um grupo próprio com o CNPJ que veio nela.
export function separarPorEmpresa(itens: ItemTributo[], estabelecimentos: Estabelecimento[]): GrupoEmpresa[] {
  const grupos = new Map<string, GrupoEmpresa>();
  for (const e of estabelecimentos) grupos.set(e.cnpj, { empresa: e, itens: [] });
  for (const i of itens) {
    const cnpj = soDigitos(i.extras?.['CNPJ do Estabelecimento'] as string);
    let g = grupos.get(cnpj);
    if (!g) {
      g = { empresa: { codigo: '', nome: 'Estabelecimento sem cadastro no 0140', cnpj, uf: '', ie: '' }, itens: [] };
      grupos.set(cnpj, g);
    }
    g.itens.push(i);
  }
  return [...grupos.values()];
}

export type ResumoCst = {
  cst: string; // '' = sem CST PIS
  rotulo: string; // "CST 06" / "Sem CST PIS"
  descricao: string;
  linhas: number;
  notas: number;
  total: number;
  valorIcms: number;
  basePis: number;
  valorPis: number;
  baseCofins: number;
  valorCofins: number;
};

export type ResumoRelatorioCst = {
  grupos: ResumoCst[];
  totais: Omit<ResumoCst, 'cst' | 'rotulo' | 'descricao'>;
  cstDivergente: number; // linhas em que o CST COFINS é diferente do CST PIS
};

// espaços repetidos na descrição do produto viram um só, como no relatório do modelo (o nome do fornecedor fica como veio)
const limpar = (t: string | null | undefined) => (t == null ? t : t.replace(/\s+/g, ' ').trim());
export function normalizarItens(itens: ItemTributo[]): ItemTributo[] {
  return itens.map((i) => ({ ...i, descricaoProduto: limpar(i.descricaoProduto) }));
}

const chaveNota = (i: ItemTributo): string => `${(i.extras?.['Chave NF-e'] as string) || ''}|${i.numeroNf || ''}|${(i.extras?.['CNPJ/CPF'] as string) || ''}`;

export function agruparPorCst(itens: ItemTributo[]): Map<string, ItemTributo[]> {
  const m = new Map<string, ItemTributo[]>();
  for (const i of itens) {
    const k = cstDe(i);
    const l = m.get(k);
    if (l) l.push(i);
    else m.set(k, [i]);
  }
  return m;
}

// "01" < "06" < "50" …; o grupo sem CST fica por último
const ordemCst = (a: string, b: string) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b));

export function resumirPorCst(itens: ItemTributo[]): ResumoRelatorioCst {
  const grupos: ResumoCst[] = [];
  const todas = new Set<string>();
  const tot = { linhas: 0, notas: 0, total: 0, valorIcms: 0, basePis: 0, valorPis: 0, baseCofins: 0, valorCofins: 0 };
  const porCst = agruparPorCst(itens);
  for (const cst of [...porCst.keys()].sort(ordemCst)) {
    const lista = porCst.get(cst)!;
    const g: ResumoCst = { cst, rotulo: rotuloCst(cst) === SEM_CST ? SEM_CST : `CST ${cst}`, descricao: cst ? DESCRICAO_CST[cst] ?? 'CST fora da Tabela 4.3.3' : 'O arquivo não trouxe o CST PIS destas linhas', linhas: lista.length, notas: 0, total: 0, valorIcms: 0, basePis: 0, valorPis: 0, baseCofins: 0, valorCofins: 0 };
    const notas = new Set<string>();
    for (const i of lista) {
      notas.add(chaveNota(i));
      todas.add(chaveNota(i));
      g.total += i.total ?? 0;
      g.valorIcms += i.valorIcms ?? 0;
      g.basePis += i.basePis ?? 0;
      g.valorPis += i.valorPis ?? 0;
      g.baseCofins += i.baseCofins ?? 0;
      g.valorCofins += i.valorCofins ?? 0;
    }
    g.notas = notas.size;
    for (const k of ['total', 'valorIcms', 'basePis', 'valorPis', 'baseCofins', 'valorCofins'] as const) {
      g[k] = r2(g[k]);
      tot[k] += g[k];
    }
    tot.linhas += g.linhas;
    grupos.push(g);
  }
  tot.notas = todas.size;
  return {
    grupos,
    totais: { ...tot, total: r2(tot.total), valorIcms: r2(tot.valorIcms), basePis: r2(tot.basePis), valorPis: r2(tot.valorPis), baseCofins: r2(tot.baseCofins), valorCofins: r2(tot.valorCofins) },
    cstDivergente: itens.filter((i) => (i.cstCofins || '').trim() !== cstDe(i)).length,
  };
}

// ---------------------------------------------------------------------
// Excel
// ---------------------------------------------------------------------

export async function gerarExcelRelatorioCst(itensOriginais: ItemTributo[], identificacao?: string): Promise<Uint8Array> {
  const itens = normalizarItens(itensOriginais);
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Portal Fiscal e Contábil';
  wb.created = new Date();
  const opcoes = { totais: true };

  adicionarAbaTributos(wb, 'ICMS-PIS-COFINS', itens, COLUNAS_RELATORIO_CST, opcoes);
  const porCst = agruparPorCst(itens);
  for (const cst of [...porCst.keys()].sort(ordemCst)) {
    adicionarAbaTributos(wb, cst ? `CST ${cst}` : SEM_CST, porCst.get(cst)!, COLUNAS_RELATORIO_CST, opcoes);
  }

  // aba de resumo
  const resumo = resumirPorCst(itens);
  const ws = wb.addWorksheet('Resumo por CST');
  const cab = ['CST PIS', 'Descrição (Tabela 4.3.3 do SPED)', 'Linhas', 'Notas', 'Total', 'Valor do ICMS', 'Base de PIS', 'Valor do PIS', 'Base de COFINS', 'Valor da COFINS'];
  ws.columns = [{ width: 14 }, { width: 70 }, { width: 10 }, { width: 10 }, { width: 18 }, { width: 16 }, { width: 18 }, { width: 16 }, { width: 18 }, { width: 16 }];
  cab.forEach((t, i) => {
    const c = ws.getRow(1).getCell(i + 1);
    c.value = t;
    c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF00753A' } };
    c.alignment = { horizontal: 'center', vertical: 'middle' };
  });
  ws.getRow(1).height = 20;
  const FMT = '_-* #,##0.00_-;\\-* #,##0.00_-;_-* "-"??_-;_-@_-';
  resumo.grupos.forEach((g, idx) => {
    const r = ws.getRow(idx + 2);
    [g.rotulo, g.descricao, g.linhas, g.notas, g.total, g.valorIcms, g.basePis, g.valorPis, g.baseCofins, g.valorCofins].forEach((v, i) => {
      const c = r.getCell(i + 1);
      c.value = v;
      if (i >= 4) c.numFmt = FMT;
    });
  });
  const rt = ws.getRow(resumo.grupos.length + 2);
  const t = resumo.totais;
  ['TOTAL', '', t.linhas, t.notas, t.total, t.valorIcms, t.basePis, t.valorPis, t.baseCofins, t.valorCofins].forEach((v, i) => {
    const c = rt.getCell(i + 1);
    c.value = v;
    c.font = { bold: true };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8F3EC' } };
    if (i >= 4) c.numFmt = FMT;
  });
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  let nota = resumo.grupos.length + 4;
  const aviso = (txt: string) => {
    const c = ws.getRow(nota++).getCell(1);
    c.value = txt;
    c.font = { italic: true, color: { argb: 'FF666666' } };
  };
  if (identificacao) aviso(`Empresa: ${identificacao}`);
  aviso('As abas "CST nn" agrupam as linhas pelo CST do PIS. "Notas" conta documentos distintos (chave da NF-e, ou número + CNPJ/CPF).');
  if (resumo.cstDivergente > 0) aviso(`Atenção: ${resumo.cstDivergente} linha(s) têm CST COFINS diferente do CST PIS; elas estão no grupo do CST PIS.`);

  const buffer = await wb.xlsx.writeBuffer();
  return new Uint8Array(buffer);
}

// ---------------------------------------------------------------------
// PDF
// ---------------------------------------------------------------------

const v = (n: number | null | undefined) => (n === null || n === undefined ? '—' : brl(n));
const aliq = (n: number | null | undefined) => (n === null || n === undefined ? '—' : n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 4 }));
const dataTxt = (d: unknown): string => (d instanceof Date ? d.toLocaleDateString('pt-BR', { timeZone: 'UTC' }) : typeof d === 'string' ? d : '');

export async function gerarPdfRelatorioCst(itensOriginais: ItemTributo[], meta: MetaRelatorio, nomeBase: string, incluirDetalhe: boolean) {
  const itens = normalizarItens(itensOriginais);
  const resumo = resumirPorCst(itens);
  const tabelas: TabelaPdf[] = [
    {
      titulo: 'Resumo por CST (PIS/COFINS)',
      fonte: 7,
      colunas: [
        { t: 'CST PIS', w: 12 },
        { t: 'Descrição', w: 70 },
        { t: 'Linhas', w: 9, a: 'r' },
        { t: 'Notas', w: 9, a: 'r' },
        { t: 'Total', w: 18, a: 'r' },
        { t: 'Valor do ICMS', w: 15, a: 'r' },
        { t: 'Base de PIS', w: 16, a: 'r' },
        { t: 'Valor do PIS', w: 14, a: 'r' },
        { t: 'Base de COFINS', w: 16, a: 'r' },
        { t: 'Valor da COFINS', w: 15, a: 'r' },
      ],
      linhas: resumo.grupos.map((g) => [g.rotulo, g.descricao, g.linhas.toLocaleString('pt-BR'), g.notas.toLocaleString('pt-BR'), v(g.total), v(g.valorIcms), v(g.basePis), v(g.valorPis), v(g.baseCofins), v(g.valorCofins)]),
      totais: ['TOTAL', '', resumo.totais.linhas.toLocaleString('pt-BR'), resumo.totais.notas.toLocaleString('pt-BR'), v(resumo.totais.total), v(resumo.totais.valorIcms), v(resumo.totais.basePis), v(resumo.totais.valorPis), v(resumo.totais.baseCofins), v(resumo.totais.valorCofins)],
    },
  ];
  if (incluirDetalhe) {
    const porCst = agruparPorCst(itens);
    for (const g of resumo.grupos) {
      const lista = porCst.get(g.cst)!;
      tabelas.push({
        titulo: `${g.rotulo} — ${g.descricao} (${g.linhas.toLocaleString('pt-BR')} linha(s), ${g.notas.toLocaleString('pt-BR')} nota(s))`,
        fonte: 5.6,
        colunas: [
          { t: 'Nota', w: 9 },
          { t: 'Emissão', w: 10 },
          { t: 'Fornecedor/Cliente', w: 28 },
          { t: 'Produto', w: 38 },
          { t: 'N.C.M.', w: 10 },
          { t: 'Alíq. PIS', w: 8, a: 'r' },
          { t: 'Alíq. COFINS', w: 10, a: 'r' },
          { t: 'Total', w: 13, a: 'r' },
          { t: 'ICMS', w: 11, a: 'r' },
          { t: 'Base PIS', w: 13, a: 'r' },
          { t: 'Base COFINS', w: 13, a: 'r' },
          { t: 'PIS', w: 10, a: 'r' },
          { t: 'COFINS', w: 11, a: 'r' },
        ],
        linhas: lista.map((i) => [
          i.numeroNf || '—',
          dataTxt(i.extras?.['Emissão']),
          String(i.extras?.['Fornecedor/Cliente'] ?? ''),
          [i.codigoProduto, i.descricaoProduto].filter(Boolean).join(' - '),
          i.ncm || '—',
          aliq(i.aliquotaPis),
          aliq(i.aliquotaCofins),
          v(i.total),
          v(i.valorIcms),
          v(i.basePis),
          v(i.baseCofins),
          v(i.valorPis),
          v(i.valorCofins),
        ]),
        totais: ['TOTAL', '', '', '', '', '', '', v(g.total), v(g.valorIcms), v(g.basePis), v(g.baseCofins), v(g.valorPis), v(g.valorCofins)],
      });
    }
  }
  const obs = [
    'Valores direto dos registros do SPED (itens C170, C175 e fretes D100/D101/D105): nada é estimado. Os totais são somas dessas linhas; "—" = o arquivo não trouxe o campo.',
    'Agrupado pelo CST do PIS. Descrições conforme a Tabela 4.3.3 do SPED (Código de Situação Tributária — PIS/COFINS).',
  ];
  if (resumo.cstDivergente > 0) obs.push(`Atenção: ${resumo.cstDivergente} linha(s) têm CST COFINS diferente do CST PIS; elas aparecem no grupo do CST PIS.`);
  if (!incluirDetalhe) obs.push('Este PDF traz só o resumo por CST; o detalhamento linha a linha está no Excel (uma aba por CST).');
  await gerarPdf(meta, tabelas, nomeBase, obs);
}
