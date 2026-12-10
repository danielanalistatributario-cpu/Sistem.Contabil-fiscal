// Conciliação SPED Fiscal × relatórios de entrada e saída do Protheus.
//
// Chave de acesso é o identificador principal; sem ela, operação + modelo + série + número + CNPJ/CPF.
// Nada é alterado no SPED: o resultado são apontamentos para o contador decidir.

import type { ArquivoEfd, DocEfd } from '../efd-icms/tipos';
import type { DocRelatorio } from './relatorio';

export const TOLERANCIA_VALOR = 0.05;

// documentos que o SPED traz sem valor (não precisam estar nos relatórios)
const SIT_SEM_VALOR: Record<string, string> = { '02': 'cancelada', '03': 'cancelada (extemporânea)', '04': 'denegada', '05': 'inutilizada' };
const CFOP_SERVICO = new Set(['1933', '2933', '5933', '6933']);

export type Categoria = 'CONCILIADO' | 'DIVERGENTE' | 'AUSENTE_SPED' | 'AUSENTE_RELATORIO' | 'NAO_ESPERADO';

export const ROTULO_CATEGORIA: Record<Categoria, string> = {
  CONCILIADO: 'Conciliados',
  DIVERGENTE: 'Com divergências',
  AUSENTE_SPED: 'Ausentes no SPED',
  AUSENTE_RELATORIO: 'Ausentes nos relatórios',
  NAO_ESPERADO: 'Fora do SPED por regra',
};

export type Divergencia = { tipo: 'Valor' | 'CFOP' | 'Data' | 'Modelo/Série/Número' | 'CNPJ/CPF' | 'Situação' | 'Duplicidade'; texto: string };

export type Resultado = {
  id: string;
  categoria: Categoria;
  oper: 'E' | 'S';
  modelo: string;
  serie: string;
  numero: string;
  chave: string;
  emissao: string | null;
  cnpjCpf: string;
  nome: string;
  cfops: string[];
  valor: number; // do relatório; quando só há SPED, o do SPED
  valorSped: number | null;
  valorIcms: number;
  divergencias: Divergencia[];
  motivo: string; // por que não é esperado no SPED, ou observação
  cruzadoPor: 'chave' | 'campos' | null;
  relatorio: DocRelatorio | null;
  sped: DocEfd | null;
};

export type Resumo = {
  docsRelatorio: number;
  docsSped: number; // documentos do SPED com valor, nas operações importadas
  semValorSped: number; // canceladas/inutilizadas/denegadas sem correspondência (esperado)
  porCategoria: Record<Categoria, { docs: number; valor: number }>;
  percentual: number | null; // conciliados ÷ documentos do relatório esperados no SPED
  operacoes: { entrada: boolean; saida: boolean };
};

const r2 = (n: number) => Math.round(n * 100) / 100;
const digitos = (s: string | null | undefined) => (s || '').replace(/\D/g, '');
const inteiro = (s: string) => {
  const n = parseInt(digitos(s), 10);
  return Number.isNaN(n) ? (s || '').trim() : String(n);
};
const brl = (n: number) => n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const br = (iso: string | null) => (iso ? iso.split('-').reverse().join('/') : '—');

const chaveCampos = (oper: string, modelo: string, serie: string, numero: string, cnpj: string) => [oper, modelo, inteiro(serie), inteiro(numero), digitos(cnpj)].join('|');
const chaveSemCnpj = (oper: string, modelo: string, numero: string) => [oper, modelo, inteiro(numero)].join('|');

const cfopsSped = (d: DocEfd) => [...new Set(d.linhas.map((l) => l.cfop).filter(Boolean))].sort();

function comparar(rel: DocRelatorio, sped: DocEfd): Divergencia[] {
  const out: Divergencia[] = [];
  const sit = SIT_SEM_VALOR[sped.sit];
  if (sit) {
    out.push({ tipo: 'Situação', texto: `No SPED consta como ${sit}; no relatório consta com valor de ${brl(rel.valor)}.` });
    return out;
  }
  if (!rel.valorIncompleto) {
    // o relatório pode vir bruto: aceita também o valor das mercadorias do SPED (abatimento/ICMS desonerado)
    const alvos = [sped.vlDoc, r2(sped.vlMerc - sped.vlDesc + sped.vlFrt + sped.vlSeg + sped.vlOutDa)].filter((v) => v > 0);
    if (alvos.every((v) => Math.abs(v - rel.valor) > TOLERANCIA_VALOR) && !(sped.vlDoc === 0 && rel.valor === 0)) {
      out.push({ tipo: 'Valor', texto: `Relatório ${brl(rel.valor)} · SPED ${brl(sped.vlDoc)} (diferença ${brl(r2(rel.valor - sped.vlDoc))}).` });
    }
  }
  const a = rel.cfops.join(', ');
  const b = cfopsSped(sped).join(', ');
  if (b && a !== b) out.push({ tipo: 'CFOP', texto: `Relatório ${a || '—'} · SPED ${b}.` });
  if (rel.emissao && sped.dtDoc && rel.emissao !== sped.dtDoc) out.push({ tipo: 'Data', texto: `Emissão: relatório ${br(rel.emissao)} · SPED ${br(sped.dtDoc)}.` });
  if (rel.oper === 'E' && rel.data && sped.dtES && rel.data !== sped.dtES) out.push({ tipo: 'Data', texto: `Entrada: relatório ${br(rel.data)} · SPED ${br(sped.dtES)}.` });
  if (rel.modelo !== sped.codMod) out.push({ tipo: 'Modelo/Série/Número', texto: `Modelo: relatório ${rel.modelo} · SPED ${sped.codMod}.` });
  if (sped.serie && inteiro(rel.serie) !== inteiro(sped.serie)) out.push({ tipo: 'Modelo/Série/Número', texto: `Série: relatório ${rel.serie} · SPED ${sped.serie}.` });
  if (inteiro(rel.numero) !== inteiro(sped.numero)) out.push({ tipo: 'Modelo/Série/Número', texto: `Número: relatório ${rel.numero} · SPED ${sped.numero}.` });
  const cr = digitos(rel.cnpjCpf);
  const cs = digitos(sped.partDoc);
  if (cr && cs && cr !== cs) out.push({ tipo: 'CNPJ/CPF', texto: `Participante: relatório ${cr} · SPED ${cs}.` });
  return out;
}

function motivoForaDoSped(d: DocRelatorio, cnpjSped: string, dtIni: string, dtFin: string): string {
  if (d.modelo === '00') return 'Modelo 00: controle interno do Protheus, não é documento fiscal.';
  if (d.cfops.length > 0 && d.cfops.every((c) => CFOP_SERVICO.has(c))) return 'Nota de serviço (CFOP x933): em regra não é escriturada na EFD ICMS/IPI.';
  const referencia = d.oper === 'E' ? d.data ?? d.emissao : d.emissao;
  if (referencia && dtIni && dtFin && (referencia < dtIni || referencia > dtFin)) return `${d.oper === 'E' ? 'Entrada' : 'Emissão'} em ${br(referencia)}, fora do período do SPED.`;
  // saída cuja chave é de outro CNPJ: pertence a outro estabelecimento
  if (d.oper === 'S' && d.chave && cnpjSped && d.chave.slice(6, 20) !== cnpjSped) return `Chave emitida por outro CNPJ (${d.chave.slice(6, 20)}): outro estabelecimento.`;
  return '';
}

export function conciliar(sped: ArquivoEfd, documentos: DocRelatorio[]): { resultados: Resultado[]; resumo: Resumo } {
  const operacoes = { entrada: documentos.some((d) => d.oper === 'E'), saida: documentos.some((d) => d.oper === 'S') };
  const cnpjSped = digitos(sped.cabecalho.cnpj);
  const docsSped = sped.docs.filter((d) => (d.oper === 'E' ? operacoes.entrada : operacoes.saida));

  const porChave = new Map<string, DocEfd[]>();
  const porCampos = new Map<string, DocEfd[]>();
  const porNumero = new Map<string, DocEfd[]>();
  const push = (m: Map<string, DocEfd[]>, k: string, d: DocEfd) => {
    const l = m.get(k);
    if (l) l.push(d);
    else m.set(k, [d]);
  };
  for (const d of docsSped) {
    if (digitos(d.chave).length === 44) push(porChave, digitos(d.chave), d);
    push(porCampos, chaveCampos(d.oper, d.codMod, d.serie, d.numero, d.partDoc), d);
    push(porNumero, chaveSemCnpj(d.oper, d.codMod, d.numero), d);
  }

  const usados = new Set<number>();
  const par = new Map<string, { doc: DocEfd; por: 'chave' | 'campos'; repetidos: number }>();
  const livre = (l: DocEfd[] | undefined) => (l ?? []).filter((d) => !usados.has(d.id));

  // 1ª passada: chave de acesso
  for (const r of documentos) {
    if (!r.chave) continue;
    const l = livre(porChave.get(r.chave));
    if (l.length === 0) continue;
    // com a chave repetida no SPED, prefere o registro com valor
    const escolhido = l.find((d) => !SIT_SEM_VALOR[d.sit]) ?? l[0];
    l.forEach((d) => usados.add(d.id));
    par.set(r.id, { doc: escolhido, por: 'chave', repetidos: l.length - 1 });
  }
  // 2ª passada: campos (só quando um dos lados não tem chave — chaves diferentes são documentos diferentes)
  const semConflito = (r: DocRelatorio) => (d: DocEfd) => !r.chave || digitos(d.chave).length !== 44;
  for (const r of documentos) {
    if (par.has(r.id)) continue;
    const l = livre(porCampos.get(chaveCampos(r.oper, r.modelo, r.serie, r.numero, r.cnpjCpf))).filter(semConflito(r));
    if (l.length > 0) {
      usados.add(l[0].id);
      par.set(r.id, { doc: l[0], por: 'campos', repetidos: 0 });
    }
  }
  // 3ª passada: mesmo número e valor, com CNPJ ou série diferentes (vira divergência)
  for (const r of documentos) {
    if (par.has(r.id)) continue;
    const l = livre(porNumero.get(chaveSemCnpj(r.oper, r.modelo, r.numero)))
      .filter(semConflito(r))
      .filter((d) => Math.abs(d.vlDoc - r.valor) <= TOLERANCIA_VALOR);
    if (l.length === 1) {
      usados.add(l[0].id);
      par.set(r.id, { doc: l[0], por: 'campos', repetidos: 0 });
    }
  }

  // possível duplicidade no relatório: mesmo número/série/CNPJ com chaves diferentes
  const contagem = new Map<string, number>();
  for (const r of documentos) {
    if (r.modelo === '00') continue;
    const k = chaveCampos(r.oper, r.modelo, r.serie, r.numero, r.cnpjCpf);
    contagem.set(k, (contagem.get(k) ?? 0) + 1);
  }

  const resultados: Resultado[] = [];
  for (const r of documentos) {
    const m = par.get(r.id);
    const base = {
      id: `R|${r.id}`, oper: r.oper, modelo: r.modelo, serie: r.serie, numero: r.numero, chave: r.chave, emissao: r.emissao, cnpjCpf: r.cnpjCpf, nome: r.nome,
      cfops: r.cfops, valor: r.valor, valorIcms: r.valorIcms, relatorio: r,
    };
    if (!m) {
      const motivo = motivoForaDoSped(r, cnpjSped, sped.cabecalho.dtIni, sped.cabecalho.dtFim);
      resultados.push({ ...base, categoria: motivo ? 'NAO_ESPERADO' : 'AUSENTE_SPED', valorSped: null, divergencias: [], motivo, cruzadoPor: null, sped: null });
      continue;
    }
    const divergencias = comparar(r, m.doc);
    if (m.repetidos > 0) divergencias.push({ tipo: 'Duplicidade', texto: `A chave aparece ${m.repetidos + 1} vezes no SPED.` });
    if (r.duplicidadeNoRelatorio) divergencias.push({ tipo: 'Duplicidade', texto: 'Há item repetido dentro do documento no relatório.' });
    if ((contagem.get(chaveCampos(r.oper, r.modelo, r.serie, r.numero, r.cnpjCpf)) ?? 0) > 1) divergencias.push({ tipo: 'Duplicidade', texto: 'Há outro documento no relatório com o mesmo número, série e CNPJ/CPF.' });
    resultados.push({
      ...base,
      categoria: divergencias.length > 0 ? 'DIVERGENTE' : 'CONCILIADO',
      valorSped: m.doc.vlDoc,
      divergencias,
      motivo: r.valorIncompleto ? 'Há valor em branco no relatório: o valor não foi comparado.' : '',
      cruzadoPor: m.por,
      sped: m.doc,
    });
  }

  let semValorSped = 0;
  for (const d of docsSped) {
    if (usados.has(d.id)) continue;
    if (SIT_SEM_VALOR[d.sit]) {
      semValorSped++;
      continue;
    }
    resultados.push({
      id: `S|${d.id}`, categoria: 'AUSENTE_RELATORIO', oper: d.oper, modelo: d.codMod, serie: d.serie, numero: d.numero, chave: digitos(d.chave), emissao: d.dtDoc,
      cnpjCpf: digitos(d.partDoc), nome: d.partNome, cfops: cfopsSped(d), valor: d.vlDoc, valorSped: d.vlDoc, valorIcms: r2(d.linhas.reduce((s, l) => s + l.vlIcms, 0)),
      divergencias: [], motivo: '', cruzadoPor: null, relatorio: null, sped: d,
    });
  }

  const porCategoria = { CONCILIADO: { docs: 0, valor: 0 }, DIVERGENTE: { docs: 0, valor: 0 }, AUSENTE_SPED: { docs: 0, valor: 0 }, AUSENTE_RELATORIO: { docs: 0, valor: 0 }, NAO_ESPERADO: { docs: 0, valor: 0 } };
  for (const x of resultados) {
    porCategoria[x.categoria].docs++;
    porCategoria[x.categoria].valor += x.valor;
  }
  for (const k of Object.keys(porCategoria) as Categoria[]) porCategoria[k].valor = r2(porCategoria[k].valor);
  const esperados = porCategoria.CONCILIADO.docs + porCategoria.DIVERGENTE.docs + porCategoria.AUSENTE_SPED.docs;

  resultados.sort((a, b) => a.oper.localeCompare(b.oper) || (a.emissao ?? '').localeCompare(b.emissao ?? '') || Number(inteiro(a.numero)) - Number(inteiro(b.numero)));
  return {
    resultados,
    resumo: {
      docsRelatorio: documentos.length,
      docsSped: docsSped.filter((d) => !SIT_SEM_VALOR[d.sit]).length,
      semValorSped,
      porCategoria,
      percentual: esperados > 0 ? porCategoria.CONCILIADO.docs / esperados : null,
      operacoes,
    },
  };
}
