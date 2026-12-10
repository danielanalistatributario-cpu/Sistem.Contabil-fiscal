// Lê o relatório "NF-e de Entrada e Saída" do Protheus (uma linha por item) e agrupa por documento,
// para a conciliação com o SPED Fiscal. Roda no navegador.

import * as XLSX from 'xlsx';

export type ItemDocRelatorio = {
  item: string;
  produto: string;
  ncm: string;
  tes: string;
  cfop: string;
  cstIcms: string;
  qtde: number;
  unitario: number;
  total: number | null; // null = valor em branco no relatório
  baseIcms: number;
  aliqIcms: number;
  valorIcms: number;
  origem: string; // origem da mercadoria (1º dígito do CST do ICMS)
  desconto: number;
  frete: number;
  despesa: number;
  seguro: number;
};

export type DocRelatorio = {
  id: string;
  oper: 'E' | 'S';
  tipoNf: string; // N normal · D devolução…
  modelo: string;
  especie: string;
  serie: string;
  numero: string;
  chave: string; // 44 dígitos ou ''
  emissao: string | null; // AAAA-MM-DD
  data: string | null; // data de entrada/saída
  cnpjCpf: string;
  nome: string;
  uf: string;
  filial: string;
  cfops: string[];
  valor: number; // total − desconto + frete + despesa + seguro
  valorIncompleto: boolean; // alguma linha sem valor no relatório
  baseIcms: number;
  valorIcms: number;
  itens: ItemDocRelatorio[];
  arquivo: string;
  duplicidadeNoRelatorio: boolean; // mesmo item repetido dentro do documento
};

const r2 = (n: number) => Math.round(n * 100) / 100;
const texto = (v: unknown) => String(v ?? '').trim();
const digitos = (v: unknown) => texto(v).replace(/\D/g, '');
const codigoInicial = (v: unknown) => /^\s*(\d+)/.exec(texto(v))?.[1] ?? '';
const norm = (v: unknown) => texto(v).toLowerCase().replace(/[^a-z0-9]/g, '');
const MODELO_VALIDO = /^(\d{2}|1B|2D)$/i;

function numero(v: unknown): number | null {
  if (typeof v === 'number') return v;
  const s = texto(v);
  if (!s) return null;
  const n = parseFloat(s.includes(',') ? s.replace(/\./g, '').replace(',', '.') : s);
  return Number.isNaN(n) ? null : n;
}

function dataIso(v: unknown): string | null {
  if (typeof v === 'number' && v > 20000) return new Date(Math.round((v - 25569) * 86400000)).toISOString().slice(0, 10);
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(texto(v));
  return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : null;
}

type Linha = ItemDocRelatorio & {
  chaveDoc: string;
  cab: Omit<DocRelatorio, 'id' | 'cfops' | 'valor' | 'valorIncompleto' | 'baseIcms' | 'valorIcms' | 'itens' | 'duplicidadeNoRelatorio'>;
  extra: number; // frete + despesa + seguro − desconto
};

function linhasDaAba(aoa: unknown[][], arquivo: string): Linha[] | null {
  const iCab = aoa.slice(0, 10).findIndex((l) => {
    const c = l.map(norm);
    return c.includes('notafiscal') && c.includes('movto') && c.includes('chavenf');
  });
  if (iCab < 0) return null;
  const cab = aoa[iCab].map(norm);
  const col = (n: string) => cab.indexOf(n);
  const ix = {
    filial: col('filial'), nf: col('notafiscal'), serie: col('serienf'), modelo: col('modelo'), especie: col('especie'), item: col('itemnf'), tipo: col('tiponf'), movto: col('movto'),
    emissao: col('emissao'), data: col('data'), doc: col('cnpjcpf'), nome: col('forneccliente'), uf: col('ufdanf'), produto: col('produto'), ncm: col('ncm'), tes: col('tes'), cfop: col('cfop'),
    cstIcms: col('csticms'), qtde: col('qtde'), unit: col('unitario'), total: col('total'), desc: col('desconto'), frete: col('frete'), desp: col('despesa'), seguro: col('seguro'),
    baseIcms: col('baseicms'), aliq: col('aliqicms'), icms: col('valoricms'), chave: col('chavenf'), origem: col('origem'),
  };
  const faltando = (['nf', 'modelo', 'movto', 'emissao', 'cfop', 'total', 'chave'] as const).filter((k) => ix[k] < 0);
  if (faltando.length > 0) throw new Error(`O relatório "${arquivo}" não tem a(s) coluna(s): ${faltando.join(', ')}.`);

  const out: Linha[] = [];
  for (const l of aoa.slice(iCab + 1)) {
    const modelo = texto(l[ix.modelo]);
    const movto = texto(l[ix.movto]).toUpperCase();
    const nf = digitos(l[ix.nf]);
    // linhas de totalização/pivot coladas abaixo do relatório não têm modelo e movimento válidos
    if (!MODELO_VALIDO.test(modelo) || (movto !== 'E' && movto !== 'S') || !nf) continue;
    const chaveBruta = digitos(l[ix.chave]);
    const chave = chaveBruta.length === 44 ? chaveBruta : '';
    const serie = texto(l[ix.serie]);
    const cnpjCpf = digitos(l[ix.doc]);
    const frete = numero(l[ix.frete]) ?? 0;
    const extra = frete + (numero(l[ix.desp]) ?? 0) + (numero(l[ix.seguro]) ?? 0) - (numero(l[ix.desc]) ?? 0);
    out.push({
      chaveDoc: chave || [movto, modelo, serie, nf, cnpjCpf].join('|'),
      cab: {
        oper: movto, tipoNf: texto(l[ix.tipo]), modelo, especie: texto(l[ix.especie]), serie, numero: nf, chave,
        emissao: dataIso(l[ix.emissao]), data: dataIso(l[ix.data]), cnpjCpf, nome: texto(l[ix.nome]).replace(/\s+/g, ' '), uf: texto(l[ix.uf]), filial: texto(l[ix.filial]), arquivo,
      },
      item: texto(l[ix.item]),
      produto: texto(l[ix.produto]).replace(/\s+/g, ' '),
      ncm: codigoInicial(l[ix.ncm]),
      tes: codigoInicial(l[ix.tes]),
      cfop: codigoInicial(l[ix.cfop]),
      cstIcms: codigoInicial(l[ix.cstIcms]),
      qtde: numero(l[ix.qtde]) ?? 0,
      unitario: numero(l[ix.unit]) ?? 0,
      total: numero(l[ix.total]),
      baseIcms: numero(l[ix.baseIcms]) ?? 0,
      aliqIcms: numero(l[ix.aliq]) ?? 0,
      valorIcms: numero(l[ix.icms]) ?? 0,
      origem: codigoInicial(l[ix.origem]),
      desconto: numero(l[ix.desc]) ?? 0,
      frete,
      despesa: numero(l[ix.desp]) ?? 0,
      seguro: numero(l[ix.seguro]) ?? 0,
      extra,
    });
  }
  return out;
}

// Versão mais completa de um documento repetido (outra aba ou outro arquivo): mais itens e, no empate,
// menos valores em branco.
const maisCompleto = (a: Linha[], b: Linha[] | undefined) =>
  !b || a.length > b.length || (a.length === b.length && a.filter((l) => l.total !== null).length > b.filter((l) => l.total !== null).length);

// Um arquivo pode ter várias abas no mesmo formato (cópias do relatório): para cada documento vale a
// aba em que ele tem mais itens, para não somar o mesmo documento duas vezes.
export function lerRelatorioProtheus(dados: ArrayBuffer | Uint8Array, arquivo: string): Linha[] {
  const wb = XLSX.read(dados, { type: 'array', dense: true });
  const porDoc = new Map<string, Linha[]>();
  let achouAba = false;
  for (const nome of wb.SheetNames) {
    const linhas = linhasDaAba(XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[nome], { header: 1, raw: true, defval: '' }), arquivo);
    if (!linhas) continue;
    achouAba = true;
    const daAba = new Map<string, Linha[]>();
    for (const l of linhas) {
      const g = daAba.get(l.chaveDoc);
      if (g) g.push(l);
      else daAba.set(l.chaveDoc, [l]);
    }
    for (const [k, g] of daAba) if (maisCompleto(g, porDoc.get(k))) porDoc.set(k, g);
  }
  if (!achouAba) throw new Error(`Não encontrei em "${arquivo}" a aba do relatório "NF-e de Entrada e Saída" (colunas Nota Fiscal, Movto e Chave NF).`);
  return [...porDoc.values()].flat();
}

// Junta os relatórios importados e monta os documentos. O mesmo documento em dois arquivos conta uma vez.
export function montarDocumentos(arquivos: { nome: string; linhas: Linha[] }[]): DocRelatorio[] {
  const docs = new Map<string, Linha[]>();
  for (const a of arquivos) {
    const doArquivo = new Map<string, Linha[]>();
    for (const l of a.linhas) {
      const g = doArquivo.get(l.chaveDoc);
      if (g) g.push(l);
      else doArquivo.set(l.chaveDoc, [l]);
    }
    for (const [k, g] of doArquivo) if (maisCompleto(g, docs.get(k))) docs.set(k, g);
  }
  return [...docs].map(([id, linhas]) => {
    const itensVistos = new Set<string>();
    let repetido = false;
    for (const l of linhas) {
      const k = `${l.item}|${l.produto}|${l.total}`;
      if (l.item && itensVistos.has(k)) repetido = true;
      itensVistos.add(k);
    }
    return {
      id,
      ...linhas[0].cab,
      cfops: [...new Set(linhas.map((l) => l.cfop).filter(Boolean))].sort(),
      valor: r2(linhas.reduce((s, l) => s + (l.total ?? 0) + l.extra, 0)),
      valorIncompleto: linhas.some((l) => l.total === null),
      baseIcms: r2(linhas.reduce((s, l) => s + l.baseIcms, 0)),
      valorIcms: r2(linhas.reduce((s, l) => s + l.valorIcms, 0)),
      itens: linhas.map(({ item, produto, ncm, tes, cfop, cstIcms, qtde, unitario, total, baseIcms, aliqIcms, valorIcms, origem, desconto, frete, despesa, seguro }) => ({ item, produto, ncm, tes, cfop, cstIcms, qtde, unitario, total, baseIcms, aliqIcms, valorIcms, origem, desconto, frete, despesa, seguro })),
      duplicidadeNoRelatorio: repetido,
    };
  });
}

export type LinhaRelatorioProtheus = Linha;
