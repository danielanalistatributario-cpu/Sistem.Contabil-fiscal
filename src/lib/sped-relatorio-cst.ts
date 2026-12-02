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
import { brl, fmtCnpj } from './efd-icms/rotulos';
import type { ConferenciaNfce } from './sped-detalhar-nfce';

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

// frase que resume o detalhamento das NFC-e pelo relatório de saída
export const textoConferencia = (c: ConferenciaNfce): string =>
  `NFC-e escrituradas só no C175: ${c.notas.toLocaleString('pt-BR')} · detalhadas por produto pelo relatório de saída: ${c.detalhadas.toLocaleString('pt-BR')} (${c.linhasProduto.toLocaleString('pt-BR')} linhas; ${c.ajustadas.toLocaleString('pt-BR')} com ajuste de centavos no maior item) · mantidas como registro analítico: ${c.naoDetalhadas.length.toLocaleString('pt-BR')}.`;

// aba com as notas que não fecharam com o relatório de saída
function abaConferencia(wb: ExcelJS.Workbook, c: ConferenciaNfce) {
  const ws = wb.addWorksheet('Conferência NFC-e');
  ws.columns = [{ width: 20 }, { width: 14 }, { width: 48 }, { width: 46 }, { width: 14 }, { width: 55 }, { width: 55 }];
  ws.getRow(1).getCell(1).value = textoConferencia(c);
  ws.getRow(1).getCell(1).font = { bold: true, color: { argb: 'FF00753A' } };
  const cab = ['CNPJ do Estabelecimento', 'Nota Fiscal', 'Chave NF-e', 'Motivo', 'Valor no SPED', 'SPED (CFOP e CST de PIS)', 'Relatório de saída (CFOP e CST de PIS)'];
  cab.forEach((t, i) => {
    const cel = ws.getRow(3).getCell(i + 1);
    cel.value = t;
    cel.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cel.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF00753A' } };
  });
  c.naoDetalhadas.forEach((n, idx) => {
    const r = ws.getRow(4 + idx);
    [n.cnpjEstabelecimento, n.numero, n.chave, n.motivo, n.valor, n.sped, n.relatorio].forEach((v, i) => {
      r.getCell(i + 1).value = v;
    });
    r.getCell(5).numFmt = '#,##0.00';
  });
  if (c.naoDetalhadas.length > 0) ws.autoFilter = { from: { row: 3, column: 1 }, to: { row: 3 + c.naoDetalhadas.length, column: cab.length } };
  else ws.getRow(4).getCell(1).value = 'Todas as NFC-e analíticas fecharam com o relatório de saída.';
  ws.views = [{ state: 'frozen', ySplit: 3 }];
}

export async function gerarExcelRelatorioCst(itensOriginais: ItemTributo[], identificacao?: string, conferencia?: ConferenciaNfce): Promise<Uint8Array> {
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
  if (conferencia) {
    aviso(textoConferencia(conferencia));
    abaConferencia(wb, conferencia);
  }

  const buffer = await wb.xlsx.writeBuffer();
  return new Uint8Array(buffer);
}

// ---------------------------------------------------------------------
// PDF
// ---------------------------------------------------------------------

const v = (n: number | null | undefined) => (n === null || n === undefined ? '—' : brl(n));
const aliq = (n: number | null | undefined) => (n === null || n === undefined ? '—' : n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 4 }));
const dataTxt = (d: unknown): string => (d instanceof Date ? d.toLocaleDateString('pt-BR', { timeZone: 'UTC' }) : typeof d === 'string' ? d : '');

function tabelaResumoCst(titulo: string, resumo: ResumoRelatorioCst): TabelaPdf {
  return {
    titulo,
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
  };
}

function tabelaDetalhe(g: ResumoCst, lista: ItemTributo[], prefixo = ''): TabelaPdf {
  return {
    titulo: `${prefixo}${g.rotulo} — ${g.descricao} (${g.linhas.toLocaleString('pt-BR')} linha(s), ${g.notas.toLocaleString('pt-BR')} nota(s))`,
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
  };
}

export async function gerarPdfRelatorioCst(itensOriginais: ItemTributo[], meta: MetaRelatorio, nomeBase: string, incluirDetalhe: boolean, conferencia?: ConferenciaNfce) {
  const itens = normalizarItens(itensOriginais);
  const resumo = resumirPorCst(itens);
  const tabelas: TabelaPdf[] = [tabelaResumoCst('Resumo por CST (PIS/COFINS)', resumo)];
  if (incluirDetalhe) {
    const porCst = agruparPorCst(itens);
    for (const g of resumo.grupos) tabelas.push(tabelaDetalhe(g, porCst.get(g.cst)!));
  }
  const obs = [
    'Valores direto dos registros do SPED (itens C170, C175 e fretes D100/D101/D105): nada é estimado. Os totais são somas dessas linhas; "—" = o arquivo não trouxe o campo.',
    'Agrupado pelo CST do PIS. Descrições conforme a Tabela 4.3.3 do SPED (Código de Situação Tributária — PIS/COFINS).',
  ];
  if (resumo.cstDivergente > 0) obs.push(`Atenção: ${resumo.cstDivergente} linha(s) têm CST COFINS diferente do CST PIS; elas aparecem no grupo do CST PIS.`);
  if (!incluirDetalhe) obs.push('Este PDF traz só o resumo por CST; o detalhamento linha a linha está no Excel (uma aba por CST).');
  if (conferencia) obs.push(textoConferencia(conferencia));
  await gerarPdf(meta, tabelas, nomeBase, obs);
}

// ---------------------------------------------------------------------
// Relatório ÚNICO de várias empresas: visão por empresa e por CST
// ---------------------------------------------------------------------

type EmpresaComResumo = { empresa: Estabelecimento; nome: string; itens: ItemTributo[]; resumo: ResumoRelatorioCst };

function prepararEmpresas(grupos: GrupoEmpresa[]): EmpresaComResumo[] {
  return grupos
    .filter((g) => g.itens.length > 0)
    .map((g) => {
      const itens = normalizarItens(g.itens);
      return { empresa: g.empresa, nome: tipoEstabelecimento(g.empresa), itens, resumo: resumirPorCst(itens) };
    });
}

const nomeAbaCst = (empresa: string, cst: string) => `${empresa} ${cst ? `CST ${cst}` : SEM_CST}`.slice(0, 31);

export async function gerarExcelRelatorioCstEmpresas(grupos: GrupoEmpresa[], conferencia?: ConferenciaNfce): Promise<Uint8Array> {
  const empresas = prepararEmpresas(grupos);
  const todos = empresas.flatMap((e) => e.itens);
  const nomeDoItem = new Map<ItemTributo, string>();
  for (const e of empresas) for (const i of e.itens) nomeDoItem.set(i, e.nome);

  const wb = new ExcelJS.Workbook();
  wb.creator = 'Portal Fiscal e Contábil';
  wb.created = new Date();
  const ws = wb.addWorksheet('Resumo Empresa x CST'); // primeira aba; preenchida no fim

  adicionarAbaTributos(wb, 'ICMS-PIS-COFINS', todos, COLUNAS_RELATORIO_CST, {
    totais: true,
    colunasIniciais: [
      { header: 'Empresa', width: 14, valor: (i) => nomeDoItem.get(i) ?? '' },
      { header: 'CNPJ do Estabelecimento', width: 20, valor: (i) => String(i.extras?.['CNPJ do Estabelecimento'] ?? '') },
    ],
  });
  for (const e of empresas) {
    const porCst = agruparPorCst(e.itens);
    for (const cst of [...porCst.keys()].sort(ordemCst)) {
      adicionarAbaTributos(wb, nomeAbaCst(e.nome, cst), porCst.get(cst)!, COLUNAS_RELATORIO_CST, { totais: true });
    }
  }

  // ----- aba de resumo -----
  const FMT = '_-* #,##0.00_-;\\-* #,##0.00_-;_-* "-"??_-;_-@_-';
  ws.columns = [{ width: 16 }, { width: 20 }, { width: 6 }, { width: 18 }, { width: 62 }, { width: 10 }, { width: 10 }, { width: 18 }, { width: 16 }, { width: 18 }, { width: 16 }, { width: 18 }, { width: 16 }];
  const cab = ['Empresa', 'CNPJ', 'UF', 'CST PIS', 'Descrição (Tabela 4.3.3 do SPED)', 'Linhas', 'Notas', 'Total', 'Valor do ICMS', 'Base de PIS', 'Valor do PIS', 'Base de COFINS', 'Valor da COFINS'];
  let n = 1;
  const cabecalho = () => {
    const r = ws.getRow(n++);
    cab.forEach((t, i) => {
      const c = r.getCell(i + 1);
      c.value = t;
      c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF00753A' } };
      c.alignment = { horizontal: 'center', vertical: 'middle' };
    });
    r.height = 20;
  };
  type Valores = ResumoRelatorioCst['totais'];
  const linha = (textos: (string | ExcelJS.CellHyperlinkValue)[], t: Valores, destaque?: string) => {
    const r = ws.getRow(n++);
    [...textos, t.linhas, t.notas, t.total, t.valorIcms, t.basePis, t.valorPis, t.baseCofins, t.valorCofins].forEach((valor, i) => {
      const c = r.getCell(i + 1);
      c.value = valor;
      if (i >= 7) c.numFmt = FMT;
      if (destaque) {
        c.font = { bold: true };
        c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: destaque } };
      } else if (typeof valor === 'object') c.font = { color: { argb: 'FF0563C1' }, underline: true };
    });
  };

  cabecalho();
  for (const e of empresas) {
    for (const g of e.resumo.grupos) {
      // o CST é um atalho para a aba com as linhas daquela empresa
      linha([e.nome, e.empresa.cnpj, e.empresa.uf, { text: g.rotulo, hyperlink: `#'${nomeAbaCst(e.nome, g.cst)}'!A1` }, g.descricao], g);
    }
    linha([`Subtotal ${e.nome}`, e.empresa.cnpj, e.empresa.uf, '', ''], e.resumo.totais, 'FFE8F3EC');
  }
  const geral = resumirPorCst(todos);
  linha(['TOTAL GERAL', '', '', '', ''], geral.totais, 'FFCDE7D6');

  n++;
  const titulo = ws.getRow(n++).getCell(1);
  titulo.value = 'Total por CST — todas as empresas';
  titulo.font = { bold: true, size: 12, color: { argb: 'FF00753A' } };
  cabecalho();
  for (const g of geral.grupos) linha(['Todas', '', '', g.rotulo, g.descricao], g);
  linha(['TOTAL', '', '', '', ''], geral.totais, 'FFCDE7D6');

  n++;
  const aviso = (txt: string) => {
    const c = ws.getRow(n++).getCell(1);
    c.value = txt;
    c.font = { italic: true, color: { argb: 'FF666666' } };
  };
  aviso('Clique no CST para abrir a aba com as linhas daquela empresa. Agrupamento pelo CST do PIS. "Notas" conta documentos distintos.');
  if (geral.cstDivergente > 0) aviso(`Atenção: ${geral.cstDivergente} linha(s) têm CST COFINS diferente do CST PIS; elas estão no grupo do CST PIS.`);
  if (conferencia) {
    aviso(textoConferencia(conferencia));
    abaConferencia(wb, conferencia);
  }
  ws.views = [{ state: 'frozen', ySplit: 1 }];

  const buffer = await wb.xlsx.writeBuffer();
  return new Uint8Array(buffer);
}

export async function gerarPdfRelatorioCstEmpresas(grupos: GrupoEmpresa[], meta: MetaRelatorio, nomeBase: string, incluirDetalhe: boolean, conferencia?: ConferenciaNfce) {
  const empresas = prepararEmpresas(grupos);
  const todos = empresas.flatMap((e) => e.itens);
  const geral = resumirPorCst(todos);
  const t = geral.totais;
  const porEmpresa: TabelaPdf = {
    titulo: 'Resumo por empresa',
    fonte: 7,
    colunas: [
      { t: 'Empresa', w: 24 },
      { t: 'CNPJ', w: 28 },
      { t: 'UF', w: 6 },
      { t: 'Linhas', w: 10, a: 'r' },
      { t: 'Notas', w: 10, a: 'r' },
      { t: 'Total', w: 20, a: 'r' },
      { t: 'Valor do ICMS', w: 16, a: 'r' },
      { t: 'Base de PIS', w: 18, a: 'r' },
      { t: 'Valor do PIS', w: 15, a: 'r' },
      { t: 'Base de COFINS', w: 18, a: 'r' },
      { t: 'Valor da COFINS', w: 16, a: 'r' },
    ],
    linhas: empresas.map((e) => {
      const s = e.resumo.totais;
      return [e.nome, fmtCnpj(e.empresa.cnpj), e.empresa.uf, s.linhas.toLocaleString('pt-BR'), s.notas.toLocaleString('pt-BR'), v(s.total), v(s.valorIcms), v(s.basePis), v(s.valorPis), v(s.baseCofins), v(s.valorCofins)];
    }),
    totais: ['TOTAL GERAL', '', '', t.linhas.toLocaleString('pt-BR'), t.notas.toLocaleString('pt-BR'), v(t.total), v(t.valorIcms), v(t.basePis), v(t.valorPis), v(t.baseCofins), v(t.valorCofins)],
  };
  const tabelas: TabelaPdf[] = [
    porEmpresa,
    ...empresas.map((e) => tabelaResumoCst(`${e.nome} — CNPJ ${fmtCnpj(e.empresa.cnpj)} (${e.empresa.uf}) — por CST`, e.resumo)),
    tabelaResumoCst('Todas as empresas — por CST', geral),
  ];
  if (incluirDetalhe) {
    for (const e of empresas) {
      const porCst = agruparPorCst(e.itens);
      for (const g of e.resumo.grupos) tabelas.push(tabelaDetalhe(g, porCst.get(g.cst)!, `${e.nome} · `));
    }
  }
  const obs = [
    'Valores direto dos registros do SPED (itens C170, C175 e fretes D100/D101/D105): nada é estimado. Empresa definida pelo CNPJ dos registros C010/D010.',
    'Agrupado pelo CST do PIS. Descrições conforme a Tabela 4.3.3 do SPED (Código de Situação Tributária — PIS/COFINS).',
  ];
  if (geral.cstDivergente > 0) obs.push(`Atenção: ${geral.cstDivergente} linha(s) têm CST COFINS diferente do CST PIS; elas aparecem no grupo do CST PIS.`);
  if (!incluirDetalhe) obs.push('Este PDF traz só os resumos; o detalhamento linha a linha está no Excel (uma aba por empresa e CST).');
  if (conferencia) obs.push(textoConferencia(conferencia));
  await gerarPdf(meta, tabelas, nomeBase, obs);
}
