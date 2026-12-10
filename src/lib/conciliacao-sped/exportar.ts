// Relatório final da conciliação em Excel e PDF (no navegador).

import ExcelJS from 'exceljs';
import { gerarPdf, type MetaRelatorio, type TabelaPdf } from '../efd-icms/exportar';
import { ROTULO_CATEGORIA, type Categoria, type Resultado, type Resumo } from './conciliar';

export type DadosExportacao = {
  resultados: Resultado[];
  resumo: Resumo;
  selecionados: Set<string>;
  usuario: string;
  meta: MetaRelatorio;
  arquivos: string[];
  nomeBase: string;
};

const ORDEM: Categoria[] = ['AUSENTE_SPED', 'DIVERGENTE', 'AUSENTE_RELATORIO', 'NAO_ESPERADO', 'CONCILIADO'];
const brl = (n: number) => n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dataBr = (iso: string | null) => (iso ? iso.split('-').reverse().join('/') : '');
const operacao = (o: 'E' | 'S') => (o === 'E' ? 'Entrada' : 'Saída');
const observacao = (r: Resultado) => [...r.divergencias.map((d) => `${d.tipo}: ${d.texto}`), r.motivo].filter(Boolean).join(' | ');

function linhasResumo(d: DadosExportacao): [string, number | string, number | string][] {
  const { resumo, resultados, selecionados } = d;
  const sel = resultados.filter((r) => selecionados.has(r.id));
  return [
    ['Documentos nos relatórios', resumo.docsRelatorio, ''],
    ['Documentos escriturados no SPED (com valor)', resumo.docsSped, ''],
    ...ORDEM.map((c): [string, number, number] => [ROTULO_CATEGORIA[c], resumo.porCategoria[c].docs, resumo.porCategoria[c].valor]),
    ['Selecionados para inclusão (ainda não incluídos)', sel.length, Math.round(sel.reduce((s, r) => s + r.valor, 0) * 100) / 100],
    ['Documentos incluídos em novo arquivo SPED', 0, 'a conciliação não altera o SPED'],
    ['Percentual de conciliação', resumo.percentual === null ? '—' : `${(resumo.percentual * 100).toFixed(1).replace('.', ',')}%`, 'conciliados ÷ documentos dos relatórios esperados no SPED'],
  ];
}

const COLUNAS: [string, number, (r: Resultado, d: DadosExportacao) => string | number | null][] = [
  ['Operação', 10, (r) => operacao(r.oper)],
  ['Modelo', 8, (r) => r.modelo],
  ['Série', 8, (r) => r.serie],
  ['Número', 13, (r) => r.numero],
  ['Emissão', 12, (r) => dataBr(r.emissao)],
  ['CNPJ/CPF', 18, (r) => r.cnpjCpf],
  ['Participante', 40, (r) => r.nome],
  ['CFOP', 16, (r) => r.cfops.join(', ')],
  ['Valor no relatório', 16, (r) => (r.relatorio ? r.valor : null)],
  ['Valor no SPED', 16, (r) => r.valorSped],
  ['ICMS', 13, (r) => r.valorIcms],
  ['Chave de acesso', 47, (r) => r.chave],
  ['Divergências / observação', 90, (r) => observacao(r)],
  ['Selecionado para inclusão', 26, (r, d) => (d.selecionados.has(r.id) ? `Sim — ${d.usuario}` : '')],
];

function aba(wb: ExcelJS.Workbook, nome: string, linhas: Resultado[], d: DadosExportacao) {
  const ws = wb.addWorksheet(nome.slice(0, 31));
  ws.columns = COLUNAS.map(([, width]) => ({ width }));
  COLUNAS.forEach(([t], i) => {
    const c = ws.getRow(1).getCell(i + 1);
    c.value = t;
    c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF00753A' } };
  });
  linhas.forEach((r, i) => {
    const row = ws.getRow(i + 2);
    COLUNAS.forEach(([, , valor], k) => {
      const v = valor(r, d);
      row.getCell(k + 1).value = v;
      if (typeof v === 'number') row.getCell(k + 1).numFmt = '#,##0.00';
    });
  });
  if (linhas.length > 0) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: linhas.length + 1, column: COLUNAS.length } };
  ws.views = [{ state: 'frozen', ySplit: 1 }];
}

export async function gerarExcelConciliacao(d: DadosExportacao): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Portal Fiscal e Contábil';
  wb.created = new Date();
  const ws = wb.addWorksheet('Resumo');
  ws.columns = [{ width: 52 }, { width: 18 }, { width: 60 }];
  [
    `Conciliação SPED Fiscal × relatórios do Protheus — ${d.meta.periodo}`,
    `${d.meta.empresa.nome} — CNPJ ${d.meta.empresa.cnpj} — IE ${d.meta.empresa.ie}`,
    `Arquivos: ${d.arquivos.join(' · ')}`,
    `Gerado por ${d.usuario} em ${new Date().toLocaleString('pt-BR')}`,
  ].forEach((t, i) => {
    const c = ws.getRow(i + 1).getCell(1);
    c.value = t;
    if (i === 0) c.font = { bold: true, size: 13, color: { argb: 'FF00753A' } };
  });
  ['Item', 'Documentos', 'Valor / observação'].forEach((t, i) => {
    const c = ws.getRow(6).getCell(i + 1);
    c.value = t;
    c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF00753A' } };
  });
  linhasResumo(d).forEach((l, i) => {
    l.forEach((v, k) => {
      const c = ws.getRow(7 + i).getCell(k + 1);
      c.value = v;
      if (k === 2 && typeof v === 'number') c.numFmt = '#,##0.00';
    });
  });
  aba(wb, 'Selecionados', d.resultados.filter((r) => d.selecionados.has(r.id)), d);
  for (const c of ORDEM) aba(wb, ROTULO_CATEGORIA[c], d.resultados.filter((r) => r.categoria === c), d);
  const buffer = await wb.xlsx.writeBuffer();
  return new Uint8Array(buffer);
}

export async function gerarPdfConciliacao(d: DadosExportacao) {
  const tabelas: TabelaPdf[] = [
    {
      titulo: 'Resultado da conciliação',
      fonte: 7.5,
      colunas: [{ t: 'Item', w: 90 }, { t: 'Documentos', w: 22, a: 'r' }, { t: 'Valor / observação', w: 90, a: 'r' }],
      linhas: linhasResumo(d).map(([a, b, c]) => [a, String(b), typeof c === 'number' ? brl(c) : c]),
    },
  ];
  const lista = (titulo: string, linhas: Resultado[]): TabelaPdf => ({
    titulo,
    fonte: 5.8,
    colunas: [
      { t: 'Op.', w: 6 },
      { t: 'Mod.', w: 6 },
      { t: 'Número', w: 13 },
      { t: 'Emissão', w: 11 },
      { t: 'Participante', w: 34 },
      { t: 'CFOP', w: 15 },
      { t: 'Relatório', w: 14, a: 'r' },
      { t: 'SPED', w: 14, a: 'r' },
      { t: 'ICMS', w: 11, a: 'r' },
      { t: 'Chave / observação', w: 66 },
    ],
    linhas: linhas.map((r) => [r.oper, r.modelo, r.numero, dataBr(r.emissao), r.nome, r.cfops.join(','), r.relatorio ? brl(r.valor) : '—', r.valorSped === null ? '—' : brl(r.valorSped), brl(r.valorIcms), observacao(r) || r.chave]),
    totais: ['', '', `${linhas.length} doc.`, '', '', '', brl(linhas.filter((r) => r.relatorio).reduce((s, r) => s + r.valor, 0)), brl(linhas.reduce((s, r) => s + (r.valorSped ?? 0), 0)), brl(linhas.reduce((s, r) => s + r.valorIcms, 0)), ''],
  });
  const sel = d.resultados.filter((r) => d.selecionados.has(r.id));
  if (sel.length > 0) tabelas.push(lista(`Selecionados para inclusão por ${d.usuario}`, sel));
  for (const c of ['AUSENTE_SPED', 'DIVERGENTE', 'AUSENTE_RELATORIO'] as Categoria[]) {
    const l = d.resultados.filter((r) => r.categoria === c);
    if (l.length > 0) tabelas.push(lista(ROTULO_CATEGORIA[c], l));
  }
  await gerarPdf(d.meta, tabelas, d.nomeBase, [
    'Cruzamento pela chave de acesso; sem chave, por operação, modelo, série, número e CNPJ/CPF. Tolerância de valor: R$ 0,05.',
    '"Fora do SPED por regra" (modelo 00, nota de serviço x933, fora do período ou de outro CNPJ) está no Excel.',
    'A conciliação não altera o arquivo SPED: nenhum documento foi incluído.',
  ]);
}
