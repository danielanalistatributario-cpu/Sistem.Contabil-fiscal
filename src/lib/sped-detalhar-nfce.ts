// Detalha por produto as NFC-e que o SPED Contribuições escritura só no registro analítico C175
// (sem produto, NCM nem item), usando o relatório de saída do Protheus ("NF-e de Entrada e Saída").
//
// O SPED continua sendo a referência: uma nota só é detalhada quando, pela mesma chave de acesso, os
// itens do relatório fecham com o C175 em cada CFOP + CST de PIS (valor, base, PIS e COFINS). Diferença
// de arredondamento de até TOLERANCIA é lançada no item de maior valor do grupo, para o total continuar
// igual ao do SPED. O que não fecha permanece como registro analítico e vai para a conferência.

import * as XLSX from 'xlsx';
import type { ItemTributo } from './analise-fiscal-excel-tributos';
import { DESCRICAO_C175 } from './sped-c175-contribuicoes';

export const TOLERANCIA = 0.05;

export type ItemRelatorio = {
  chave: string;
  numero: string;
  cfop: string;
  cstPis: string;
  cstCofins: string;
  item: string;
  codigo: string;
  descricao: string;
  ncm: string;
  cnpjCpf: string;
  cliente: string;
  cstIcms: string;
  qtde: number;
  unitario: number;
  total: number;
  desconto: number;
  baseIcms: number;
  valorIcms: number;
  basePis: number;
  aliqPis: number;
  valorPis: number;
  baseCofins: number;
  aliqCofins: number;
  valorCofins: number;
};

const r2 = (n: number) => Math.round(n * 100) / 100;
const texto = (v: unknown) => String(v ?? '').trim();
const digitos = (v: unknown) => texto(v).replace(/\D/g, '');
const numero = (v: unknown): number => {
  if (typeof v === 'number') return v;
  const s = texto(v);
  if (!s) return 0;
  const n = parseFloat(s.includes(',') ? s.replace(/\./g, '').replace(',', '.') : s);
  return Number.isNaN(n) ? 0 : n;
};
// "06-OPERACAO TRIBUTAVEL..." → "06" · "5102 -VENDAS..." → "5102"
const codigoInicial = (v: unknown) => /^\s*(\d+)/.exec(texto(v))?.[1] ?? '';
const normalizarCab = (v: unknown) => texto(v).toLowerCase().replace(/[^a-z0-9]/g, '');

// Lê as linhas de NFC-e (modelo 65) do relatório. Lança erro quando a planilha não é desse formato.
export function lerRelatorioSaida(dados: ArrayBuffer | Uint8Array): ItemRelatorio[] {
  const wb = XLSX.read(dados, { type: 'array', dense: true });
  for (const nome of wb.SheetNames) {
    const linhas = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[nome], { header: 1, raw: true, defval: '' });
    const iCab = linhas.slice(0, 10).findIndex((l) => {
      const c = l.map(normalizarCab);
      return c.includes('chavenf') && c.includes('cstpis') && c.includes('notafiscal');
    });
    if (iCab < 0) continue;
    const cab = linhas[iCab].map(normalizarCab);
    const col = (n: string) => cab.indexOf(n);
    const ix = {
      nf: col('notafiscal'), modelo: col('modelo'), item: col('itemnf'), doc: col('cnpjcpf'), cliente: col('forneccliente'), produto: col('produto'), ncm: col('ncm'),
      cfop: col('cfop'), cstIcms: col('csticms'), cstPis: col('cstpis'), cstCofins: col('cstcofins'), qtde: col('qtde'), unit: col('unitario'), total: col('total'), desc: col('desconto'),
      baseIcms: col('baseicms'), icms: col('valoricms'), baseCofins: col('basecofins'), aliqCofins: col('aliqcofins'), cofins: col('valorcofins'), basePis: col('basepis'), aliqPis: col('aliqpis'), pis: col('valorpis'), chave: col('chavenf'),
    };
    const faltando = (['nf', 'modelo', 'produto', 'cfop', 'cstPis', 'total', 'basePis', 'pis', 'baseCofins', 'cofins', 'chave'] as const).filter((k) => ix[k] < 0);
    if (faltando.length > 0) throw new Error(`O relatório de saída não tem a(s) coluna(s): ${faltando.join(', ')}.`);
    const out: ItemRelatorio[] = [];
    for (const l of linhas.slice(iCab + 1)) {
      if (texto(l[ix.modelo]) !== '65') continue;
      const chave = digitos(l[ix.chave]);
      if (chave.length !== 44) continue;
      const produto = texto(l[ix.produto]);
      const m = /^(\S+)\s+-\s*(.*)$/.exec(produto);
      out.push({
        chave,
        numero: texto(l[ix.nf]),
        cfop: codigoInicial(l[ix.cfop]),
        cstPis: codigoInicial(l[ix.cstPis]).padStart(2, '0'),
        cstCofins: codigoInicial(l[ix.cstCofins]).padStart(2, '0'),
        item: texto(l[ix.item]),
        codigo: m ? m[1] : '',
        descricao: (m ? m[2] : produto).replace(/\s+/g, ' ').trim(),
        ncm: codigoInicial(l[ix.ncm]),
        cnpjCpf: digitos(l[ix.doc]),
        cliente: texto(l[ix.cliente]).replace(/\s+/g, ' '),
        cstIcms: codigoInicial(l[ix.cstIcms]),
        qtde: numero(l[ix.qtde]),
        unitario: numero(l[ix.unit]),
        total: numero(l[ix.total]),
        desconto: numero(l[ix.desc]),
        baseIcms: numero(l[ix.baseIcms]),
        valorIcms: numero(l[ix.icms]),
        basePis: numero(l[ix.basePis]),
        aliqPis: numero(l[ix.aliqPis]),
        valorPis: numero(l[ix.pis]),
        baseCofins: numero(l[ix.baseCofins]),
        aliqCofins: numero(l[ix.aliqCofins]),
        valorCofins: numero(l[ix.cofins]),
      });
    }
    return out;
  }
  throw new Error('Não encontrei no arquivo a aba do relatório "NF-e de Entrada e Saída" (colunas Nota Fiscal, CST Pis e Chave NF).');
}

export type NotaNaoDetalhada = { cnpjEstabelecimento: string; numero: string; chave: string; motivo: string; sped: string; relatorio: string; valor: number };

export type ConferenciaNfce = {
  notas: number; // NFC-e analíticas (C175) no SPED
  detalhadas: number;
  ajustadas: number; // detalhadas com ajuste de centavos
  linhasProduto: number;
  naoDetalhadas: NotaNaoDetalhada[];
};

type Soma = { total: number; basePis: number; valorPis: number; baseCofins: number; valorCofins: number };
const CAMPOS = ['total', 'basePis', 'valorPis', 'baseCofins', 'valorCofins'] as const;
const ROTULO_CAMPO: Record<(typeof CAMPOS)[number], string> = { total: 'valor', basePis: 'base de PIS', valorPis: 'PIS', baseCofins: 'base de COFINS', valorCofins: 'COFINS' };
const zero = (): Soma => ({ total: 0, basePis: 0, valorPis: 0, baseCofins: 0, valorCofins: 0 });
const chaveGrupo = (cfop: string, cst: string) => `${cfop} CST ${cst}`;
const descreve = (g: Map<string, Soma>) => [...g].sort(([a], [b]) => a.localeCompare(b)).map(([k, s]) => `${k}: ${r2(s.total).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}`).join(' · ');

export function detalharNfce(itens: ItemTributo[], relatorio: ItemRelatorio[]): { itens: ItemTributo[]; conferencia: ConferenciaNfce } {
  const porChave = new Map<string, ItemRelatorio[]>();
  for (const r of relatorio) {
    const l = porChave.get(r.chave);
    if (l) l.push(r);
    else porChave.set(r.chave, [r]);
  }
  const analiticos = new Map<string, ItemTributo[]>();
  const chaveDoItem = (i: ItemTributo) => digitos(i.extras?.['Chave NF-e']);
  const ehAnalitico = (i: ItemTributo) => i.descricaoProduto === DESCRICAO_C175 && String(i.extras?.['Modelo'] ?? '') === '65' && chaveDoItem(i).length === 44;
  for (const i of itens) {
    if (!ehAnalitico(i)) continue;
    const k = chaveDoItem(i);
    const l = analiticos.get(k);
    if (l) l.push(i);
    else analiticos.set(k, [i]);
  }

  const conf: ConferenciaNfce = { notas: analiticos.size, detalhadas: 0, ajustadas: 0, linhasProduto: 0, naoDetalhadas: [] };
  const substituir = new Map<string, ItemTributo[]>();

  for (const [chave, linhasSped] of analiticos) {
    const base = linhasSped[0];
    const sped = new Map<string, Soma>();
    for (const i of linhasSped) {
      const k = chaveGrupo(String(i.extras?.['CFOP'] ?? ''), i.cstPis ?? '');
      const s = sped.get(k) ?? zero();
      s.total += i.total ?? 0;
      s.basePis += i.basePis ?? 0;
      s.valorPis += i.valorPis ?? 0;
      s.baseCofins += i.baseCofins ?? 0;
      s.valorCofins += i.valorCofins ?? 0;
      sped.set(k, s);
    }
    const doRelatorio = porChave.get(chave);
    const naoDetalhar = (motivo: string, rel: Map<string, Soma> | null) =>
      conf.naoDetalhadas.push({
        cnpjEstabelecimento: String(base.extras?.['CNPJ do Estabelecimento'] ?? ''),
        numero: base.numeroNf ?? '',
        chave,
        motivo,
        sped: descreve(sped),
        relatorio: rel ? descreve(rel) : '—',
        valor: r2([...sped.values()].reduce((s, v) => s + v.total, 0)),
      });
    if (!doRelatorio) {
      naoDetalhar('Nota não está no relatório de saída', null);
      continue;
    }
    const rel = new Map<string, Soma>();
    for (const r of doRelatorio) {
      const k = chaveGrupo(r.cfop, r.cstPis);
      const s = rel.get(k) ?? zero();
      for (const campo of CAMPOS) s[campo] += r[campo];
      rel.set(k, s);
    }
    const grupos = new Set([...sped.keys(), ...rel.keys()]);
    if ([...grupos].some((k) => !sped.has(k) || !rel.has(k))) {
      naoDetalhar('CFOP/CST de PIS do relatório diferente do SPED', rel);
      continue;
    }
    let motivo = '';
    let ajustou = false;
    for (const k of grupos) {
      for (const campo of CAMPOS) {
        const d = Math.abs(sped.get(k)![campo] - rel.get(k)![campo]);
        if (d > TOLERANCIA + 1e-9) motivo ||= `${ROTULO_CAMPO[campo]} diferente em ${k}`;
        else if (d > 0.004) ajustou = true;
      }
    }
    if (motivo) {
      naoDetalhar(motivo, rel);
      continue;
    }

    const novos: ItemTributo[] = [];
    for (const k of grupos) {
      const doGrupo = doRelatorio.filter((r) => chaveGrupo(r.cfop, r.cstPis) === k).map((r) => ({ ...r }));
      const maior = doGrupo.reduce((a, b) => (b.total > a.total ? b : a));
      for (const campo of CAMPOS) maior[campo] = r2(maior[campo] + r2(sped.get(k)![campo] - rel.get(k)![campo]));
      for (const r of doGrupo) {
        novos.push({
          ...base,
          codigoProduto: r.codigo || null,
          descricaoProduto: r.descricao || null,
          ncm: r.ncm || null,
          extras: {
            ...base.extras,
            'CNPJ/CPF': r.cnpjCpf || base.extras?.['CNPJ/CPF'] || null,
            'Fornecedor/Cliente': r.cliente || base.extras?.['Fornecedor/Cliente'] || null,
            CFOP: r.cfop,
            Item: r.item || null,
            'CST ICMS': r.cstIcms || null,
            Quantidade: r.qtde,
            'Valor Unitário': r.unitario,
            Desconto: r.desconto,
          },
          cstPis: r.cstPis,
          aliquotaPis: r.aliqPis,
          cstCofins: r.cstCofins,
          aliquotaCofins: r.aliqCofins,
          total: r.total,
          baseIcms: r.baseIcms,
          valorIcms: r.valorIcms,
          basePis: r.basePis,
          baseCofins: r.baseCofins,
          valorPis: r.valorPis,
          valorCofins: r.valorCofins,
        });
      }
    }
    novos.sort((a, b) => String(a.extras?.['Item'] ?? '').localeCompare(String(b.extras?.['Item'] ?? '')));
    substituir.set(chave, novos);
    conf.detalhadas++;
    if (ajustou) conf.ajustadas++;
    conf.linhasProduto += novos.length;
  }

  // mantém a ordem original: os produtos entram onde estava a primeira linha analítica da nota
  const saida: ItemTributo[] = [];
  const jaEntrou = new Set<string>();
  for (const i of itens) {
    const k = ehAnalitico(i) ? chaveDoItem(i) : '';
    const novos = k ? substituir.get(k) : undefined;
    if (!novos) saida.push(i);
    else if (!jaEntrou.has(k)) {
      jaEntrou.add(k);
      for (const n of novos) saida.push(n);
    }
  }
  return { itens: saida, conferencia: conf };
}
