// Inclusão, no SPED Fiscal, de documentos de EMISSÃO PRÓPRIA aprovados pelo usuário: saídas (NF-e 55 e
// NFC-e 65) e entradas emitidas pela própria empresa (NF-e 55, ex.: compra de produtor rural).
// Entradas de fornecedor (emissão de terceiros) exigem itens (C170) e o XML — não entram aqui.
//
// Pelo Guia Prático da EFD ICMS/IPI, documento eletrônico de emissão própria é escriturado com C100 + C190
// (sem itens C170, sem novo produto). O arquivo original não é alterado: gera-se uma cópia, preservando
// byte a byte as linhas que não mudam. Também são atualizados: C990, 9900, 9999, E110 e E116.
//
// Só entra o que o relatório e o próprio SPED permitem afirmar. O que exigiria valor que não está no
// relatório (ICMS-ST, DIFAL, participante sem cadastro…) fica bloqueado com o motivo.

import type { Resultado } from './conciliar';

const CST_ACEITOS = new Set(['00', '20', '40', '41', '50', '60', '90']);
const CFOP_BLOQUEADOS = new Set(['5601', '5602', '5605', '5929']);
// entrada própria: só compra (para industrialização ou comercialização)
const CFOP_ENTRADA = new Set(['1101', '1102', '2101', '2102']);

export type Participante = { codigo: string; nome: string; documento: string };

export type DocInclusao = {
  id: string;
  oper: 'E' | 'S';
  dtES: string; // data de entrada ou de saída
  numero: string;
  serie: string;
  modelo: string;
  chave: string;
  emissao: string;
  nome: string;
  codPart: string;
  analitico: { cst: string; cfop: string; aliq: number; vlOpr: number; vlBc: number; vlIcms: number; vlRedBc: number }[];
  vlDoc: number;
  vlMerc: number;
  vlDesc: number;
  vlFrt: number;
  vlSeg: number;
  vlOutDa: number;
  vlBc: number;
  vlIcms: number;
};

export type Analise = { aptos: DocInclusao[]; bloqueados: { resultado: Resultado; motivo: string; faltaParticipante: boolean }[] };

const centavos = (n: number) => Math.round(n * 100);
const reais = (c: number) => c / 100;
const brl = (n: number) => n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// Número no formato do SPED: vírgula decimal, sem separador de milhar nem zeros à direita
export function fmtSped(n: number): string {
  return n.toFixed(2).replace(/\.00$/, '').replace(/(\.\d)0$/, '$1').replace('.', ',');
}
const numSped = (s: string) => parseFloat((s || '0').replace(',', '.')) || 0;
const ddmmaaaa = (iso: string) => `${iso.slice(8, 10)}${iso.slice(5, 7)}${iso.slice(0, 4)}`;

// bytes ↔ texto sem perda (ISO-8859-1 puro): o que não for alterado sai idêntico ao original
export function textoDeBytes(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return s;
}
export function bytesDeTexto(s: string): Uint8Array {
  const b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 0xff;
  return b;
}

export function lerParticipantes(texto: string): Participante[] {
  const out: Participante[] = [];
  for (const l of texto.split(/\r?\n/)) {
    if (!l.startsWith('|0150|')) continue;
    const c = l.split('|');
    out.push({ codigo: c[2], nome: c[3], documento: c[5] || c[6] || '' });
  }
  return out;
}

const nomeBase = (s: string) =>
  s.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();

// "076712-01 - VENDAS VAREJINHO" → código de participante do Protheus:
// SA1 (cliente) ou SA2 (fornecedor) + filial + código(6) + loja
export function codPartProtheus(nomeRelatorio: string, filial: string, cadastroDe: 'SA1' | 'SA2' = 'SA1'): { codigo: string; nome: string } | null {
  const m = /^(\S{1,6})\s*-\s*(\d{2})\s*-\s*(.+)$/.exec(nomeRelatorio.trim());
  return m ? { codigo: `${cadastroDe}${filial.padStart(2, '0')}${m[1].padEnd(6, ' ')}${m[2]}`, nome: m[3] } : null;
}

function resolverParticipante(r: Resultado, participantes: Map<string, Participante>, doSpedPorCliente: Map<string, string>): string | null {
  // 1) outra nota do mesmo cliente/fornecedor do Protheus já escriturada neste arquivo
  const herdado = doSpedPorCliente.get(`${r.oper}|${r.nome}`);
  if (herdado && participantes.has(herdado)) return herdado;
  // 2) código do Protheus existente no 0150 com o mesmo nome
  const p = codPartProtheus(r.nome, r.relatorio?.filial || '01', r.oper === 'E' ? 'SA2' : 'SA1');
  const cadastro = p ? participantes.get(p.codigo) : undefined;
  if (p && cadastro) {
    const a = nomeBase(cadastro.nome);
    const b = nomeBase(p.nome);
    if (a.startsWith(b.slice(0, 15)) || b.startsWith(a.slice(0, 15))) return cadastro.codigo;
  }
  return null;
}

export function analisarInclusao(
  selecionados: Resultado[],
  todos: Resultado[],
  cabecalho: { cnpj: string; dtIni: string; dtFim: string },
  participantes: Participante[],
  escolhas: Record<string, string> = {}
): Analise {
  const mapaPart = new Map(participantes.map((p) => [p.codigo, p]));
  const doSpedPorCliente = new Map<string, string>();
  for (const r of todos) if (r.modelo === '55' && r.sped?.codPart && r.relatorio) doSpedPorCliente.set(`${r.oper}|${r.nome}`, r.sped.codPart);
  const cnpj = cabecalho.cnpj.replace(/\D/g, '');

  const analise: Analise = { aptos: [], bloqueados: [] };
  for (const r of selecionados) {
    const bloquear = (motivo: string, faltaParticipante = false) => analise.bloqueados.push({ resultado: r, motivo, faltaParticipante });
    const rel = r.relatorio;
    if (r.categoria !== 'AUSENTE_SPED' || !rel) { bloquear('Não está na lista de ausentes no SPED.'); continue; }
    const entrada = r.oper === 'E';
    if (r.modelo !== '55' && !(r.modelo === '65' && !entrada)) { bloquear(entrada ? `Entrada modelo ${r.modelo}: só NF-e (55) emitida pela própria empresa.` : `Modelo ${r.modelo}: só NF-e (55) e NFC-e (65).`); continue; }
    if (r.chave.length !== 44 || r.chave.slice(6, 20) !== cnpj) { bloquear(entrada ? 'Entrada de fornecedor (emissão de terceiros): precisa dos itens (C170) e do XML — incluir pelo Protheus.' : 'A chave de acesso não é de emissão desta empresa.'); continue; }
    if (r.chave.slice(20, 22) !== r.modelo || Number(r.chave.slice(25, 34)) !== Number(r.numero)) { bloquear('Modelo ou número não conferem com a chave de acesso.'); continue; }
    // saída: emitida no período; entrada: entrou no período (a emissão pode ser anterior)
    const dtES = entrada ? rel.data : r.emissao;
    if (!r.emissao || !dtES || dtES < cabecalho.dtIni || dtES > cabecalho.dtFim || r.emissao > dtES) { bloquear(entrada ? 'Data de entrada fora do período do SPED ou anterior à emissão.' : 'Emissão fora do período do SPED.'); continue; }
    if (rel.tipoNf && rel.tipoNf !== 'N') { bloquear(`Tipo "${rel.tipoNf}" (não é nota normal): incluir manualmente.`); continue; }
    if (rel.valorIncompleto) { bloquear('Há item com valor em branco no relatório.'); continue; }

    let motivo = '';
    const grupos = new Map<string, DocInclusao['analitico'][number]>();
    let merc = 0, desc = 0, frt = 0, seg = 0, out = 0;
    for (const i of rel.itens) {
      const cst = i.cstIcms.padStart(2, '0');
      if (entrada) {
        if (!CFOP_ENTRADA.has(i.cfop)) motivo ||= `CFOP ${i.cfop || '—'}: nas entradas só compra (1101, 1102, 2101, 2102) — incluir manualmente.`;
        if (i.valorIcms > 0) motivo ||= 'Entrada com ICMS: o direito ao crédito é decisão contábil — incluir manualmente.';
      } else if (!/^5\d{3}$/.test(i.cfop) || CFOP_BLOQUEADOS.has(i.cfop)) motivo ||= `CFOP ${i.cfop || '—'}: operação que exige outros registros (interestadual, DIFAL, ajuste) — incluir manualmente.`;
      if (!CST_ACEITOS.has(cst)) motivo ||= `CST ${cst}: exige valores que o relatório não traz (ex.: ICMS-ST).`;
      if (['40', '41', '50', '60'].includes(cst) && i.valorIcms > 0) motivo ||= `CST ${cst} com ICMS destacado no relatório.`;
      if (i.aliqIcms > 0 && Math.abs((i.baseIcms * i.aliqIcms) / 100 - i.valorIcms) > 0.05) motivo ||= 'ICMS do item não confere com base × alíquota.';
      if (!/^\d$/.test(i.origem)) motivo ||= 'Item sem origem da mercadoria no relatório.';
      const vlOpr = centavos((i.total ?? 0) - i.desconto + i.frete + i.despesa + i.seguro);
      const chaveG = `${i.origem}${cst}|${i.cfop}|${i.aliqIcms}`;
      const g = grupos.get(chaveG) ?? { cst: `${i.origem}${cst}`, cfop: i.cfop, aliq: i.aliqIcms, vlOpr: 0, vlBc: 0, vlIcms: 0, vlRedBc: 0 };
      g.vlOpr += vlOpr;
      g.vlBc += centavos(i.baseIcms);
      g.vlIcms += centavos(i.valorIcms);
      if (cst === '20') g.vlRedBc += Math.max(0, vlOpr - centavos(i.baseIcms));
      grupos.set(chaveG, g);
      merc += centavos(i.total ?? 0);
      desc += centavos(i.desconto);
      frt += centavos(i.frete);
      seg += centavos(i.seguro);
      out += centavos(i.despesa);
    }
    if (motivo) { bloquear(motivo); continue; }

    let codPart = '';
    if (r.modelo === '55') {
      codPart = escolhas[r.id] && mapaPart.has(escolhas[r.id]) ? escolhas[r.id] : resolverParticipante(r, mapaPart, doSpedPorCliente) ?? '';
      if (!codPart) { bloquear(`${entrada ? 'Fornecedor' : 'Cliente'} sem cadastro identificado no 0150 deste SPED: escolha o participante.`, true); continue; }
    }
    const analitico = [...grupos.values()].map((g) => ({ ...g, vlOpr: reais(g.vlOpr), vlBc: reais(g.vlBc), vlIcms: reais(g.vlIcms), vlRedBc: reais(g.vlRedBc) }));
    analise.aptos.push({
      id: r.id, oper: r.oper, dtES, numero: r.numero, serie: r.serie, modelo: r.modelo, chave: r.chave, emissao: r.emissao, nome: r.nome, codPart, analitico,
      vlMerc: reais(merc), vlDesc: reais(desc), vlFrt: reais(frt), vlSeg: reais(seg), vlOutDa: reais(out), vlDoc: reais(merc - desc + frt + seg + out),
      vlBc: reais(analitico.reduce((s, a) => s + centavos(a.vlBc), 0)),
      vlIcms: reais(analitico.reduce((s, a) => s + centavos(a.vlIcms), 0)),
    });
  }
  analise.aptos.sort((a, b) => a.emissao.localeCompare(b.emissao) || a.modelo.localeCompare(b.modelo) || Number(a.numero) - Number(b.numero));
  return analise;
}

export type LinhaApuracao = { campo: string; antes: number; depois: number };

export type ArquivoCorrigido = {
  texto: string;
  inseridas: { documento: string; linhas: string[] }[];
  alteradas: { registro: string; antes: string; depois: string }[];
  apuracao: LinhaApuracao[];
  avisos: string[];
};

export function gerarSpedCorrigido(textoOriginal: string, docs: DocInclusao[], opcoes: { retificadora: boolean }): ArquivoCorrigido {
  if (docs.length === 0) throw new Error('Nenhum documento aprovado para incluir.');
  const eol = textoOriginal.includes('\r\n') ? '\r\n' : '\n';
  const todas = textoOriginal.split(eol);
  const i9999 = todas.findIndex((l) => l.startsWith('|9999|'));
  if (i9999 < 0) throw new Error('O arquivo não tem o registro 9999.');
  const linhas = todas.slice(0, i9999 + 1);
  const avisos: string[] = [];
  if (todas.slice(i9999 + 1).some((l) => l.trim() !== '')) avisos.push('A assinatura digital do arquivo original foi retirada da cópia: o novo arquivo precisa ser validado e assinado no PVA.');

  const alteradas: ArquivoCorrigido['alteradas'] = [];
  const alterar = (i: number, registro: string, campos: Record<number, string>) => {
    const c = linhas[i].split('|');
    for (const [k, v] of Object.entries(campos)) c[Number(k)] = v;
    const nova = c.join('|');
    if (nova !== linhas[i]) {
      alteradas.push({ registro, antes: linhas[i], depois: nova });
      linhas[i] = nova;
    }
  };

  // modelo de preenchimento: campos fixos como o próprio arquivo escreve as saídas daquele modelo
  const convencao = (tipo: string, indice: number, padrao: string) => {
    const [indOper, mod] = tipo.split('|');
    const conta = new Map<string, number>();
    for (const l of linhas) {
      if (!l.startsWith(`|C100|${indOper}|0|`)) continue;
      const c = l.split('|');
      if (c[5] === mod && c[6] === '00') conta.set(c[indice], (conta.get(c[indice]) ?? 0) + 1);
    }
    return [...conta].sort((a, b) => b[1] - a[1])[0]?.[0] ?? padrao;
  };
  const indPgto: Record<string, string> = {};
  const indFrt: Record<string, string> = {};
  const larguraSerie: Record<string, number> = {};
  const tipoDe = (d: DocInclusao) => `${d.oper === 'E' ? '0' : '1'}|${d.modelo}`;
  for (const t of new Set(docs.map(tipoDe))) {
    indPgto[t] = convencao(t, 13, '2');
    indFrt[t] = convencao(t, 17, '9');
    larguraSerie[t] = convencao(t, 7, '001').length || 3;
  }

  const chavesExistentes = new Set(linhas.filter((l) => l.startsWith('|C100|')).map((l) => l.split('|')[9]));
  const inseridas: ArquivoCorrigido['inseridas'] = [];
  for (const d of docs) {
    if (chavesExistentes.has(d.chave)) throw new Error(`A nota ${d.numero} já está no arquivo (chave repetida).`);
    chavesExistentes.add(d.chave);
    const nfce = d.modelo === '65';
    const t = tipoDe(d);
    const c100 = [
      'C100', d.oper === 'E' ? '0' : '1', '0', d.codPart, d.modelo, '00', String(Number(d.serie)).padStart(larguraSerie[t], '0'), String(Number(d.numero)), d.chave, ddmmaaaa(d.emissao), ddmmaaaa(d.dtES),
      fmtSped(d.vlDoc), indPgto[t], fmtSped(d.vlDesc), '0', fmtSped(d.vlMerc), indFrt[t], fmtSped(d.vlFrt), fmtSped(d.vlSeg), fmtSped(d.vlOutDa), fmtSped(d.vlBc), fmtSped(d.vlIcms),
      // NFC-e não informa ST, IPI, PIS nem COFINS; NF-e própria leva ST e IPI zerados
      ...(nfce ? ['', '', '', '', '', '', ''] : ['0', '0', '0', '', '', '', '']),
    ];
    const c190 = d.analitico.map((a) => ['C190', a.cst, a.cfop, fmtSped(a.aliq), fmtSped(a.vlOpr), fmtSped(a.vlBc), fmtSped(a.vlIcms), '0', '0', fmtSped(a.vlRedBc), '0', ''].join('|'));
    inseridas.push({ documento: `${d.modelo} ${d.serie}/${d.numero}`, linhas: [`|${c100.join('|')}|`, ...c190.map((l) => `|${l}|`)] });
  }

  // posição: depois do último documento C1xx, antes do primeiro registro seguinte do bloco C
  const pos = linhas.findIndex((l) => /^\|C[2-9]\d\d\|/.test(l));
  if (pos < 0) throw new Error('Bloco C não encontrado (registro C990).');
  const novas = inseridas.flatMap((i) => i.linhas);
  linhas.splice(pos, 0, ...novas);

  const nC100 = docs.length;
  const nC190 = novas.length - nC100;
  const indiceDe = (prefixo: string) => linhas.findIndex((l) => l.startsWith(prefixo));
  const iC990 = indiceDe('|C990|');
  alterar(iC990, 'C990', { 2: String(Number(linhas[iC990].split('|')[2]) + novas.length) });
  for (const [reg, n] of [['C100', nC100], ['C190', nC190]] as const) {
    const i = indiceDe(`|9900|${reg}|`);
    if (i < 0) throw new Error(`O arquivo não tem o totalizador 9900 de ${reg}.`);
    alterar(i, `9900 ${reg}`, { 3: String(Number(linhas[i].split('|')[3]) + n) });
  }
  const iFim = indiceDe('|9999|');
  alterar(iFim, '9999', { 2: String(Number(linhas[iFim].split('|')[2]) + novas.length) });
  if (opcoes.retificadora) alterar(indiceDe('|0000|'), '0000 (finalidade)', { 3: '1' });

  // apuração do ICMS próprio
  const apuracao: LinhaApuracao[] = [];
  const iE110 = indiceDe('|E110|');
  // só as saídas alteram a apuração; entradas com ICMS não são aceitas aqui
  const debitoNovo = docs.filter((d) => d.oper === 'S').reduce((s, d) => s + centavos(d.vlIcms), 0);
  if (iE110 < 0) {
    if (debitoNovo > 0) throw new Error('O arquivo não tem E110: não é possível atualizar a apuração.');
  } else {
    const c = linhas[iE110].split('|');
    const v = (k: number) => centavos(numSped(c[k]));
    const [debitos, apurado, deducoes, recolher, transportar] = [v(2), v(11), v(12), v(13), v(14)];
    const saldo = (apurado > 0 ? apurado : -transportar) + debitoNovo;
    const novoApurado = Math.max(saldo, 0);
    const novoRecolher = Math.max(novoApurado - deducoes, 0);
    const novoTransportar = Math.max(-saldo, 0);
    alterar(iE110, 'E110', {
      2: fmtSped(reais(debitos + debitoNovo)),
      11: fmtSped(reais(novoApurado)),
      13: fmtSped(reais(novoRecolher)),
      14: fmtSped(reais(novoTransportar)),
    });
    apuracao.push(
      { campo: 'Débitos pelas saídas (E110)', antes: reais(debitos), depois: reais(debitos + debitoNovo) },
      { campo: 'Saldo devedor apurado', antes: reais(apurado), depois: reais(novoApurado) },
      { campo: 'ICMS a recolher', antes: reais(recolher), depois: reais(novoRecolher) },
      { campo: 'Saldo credor a transportar', antes: reais(transportar), depois: reais(novoTransportar) }
    );

    const diferenca = novoRecolher - recolher;
    if (diferenca !== 0) {
      let iE116 = linhas.findIndex((l) => l.startsWith('|E116|000|'));
      if (iE116 < 0) iE116 = linhas.findIndex((l) => l.startsWith('|E116|'));
      const valor = iE116 >= 0 ? centavos(numSped(linhas[iE116].split('|')[3])) + diferenca : -1;
      if (iE116 < 0 || valor < 0) {
        avisos.push(`O ICMS a recolher mudou em ${brl(reais(diferenca))} e não há E116 de ICMS próprio para ajustar: informe a obrigação (vencimento e código de receita) no PVA.`);
      } else {
        const antes = numSped(linhas[iE116].split('|')[3]);
        alterar(iE116, 'E116', { 3: fmtSped(reais(valor)) });
        apuracao.push({ campo: 'Guia do ICMS próprio (E116)', antes, depois: reais(valor) });
        avisos.push(`O ICMS a recolher aumentou ${brl(reais(diferenca))}. Se a guia do período já foi paga, recolha a diferença com os acréscimos legais.`);
      }
    }
    if (transportar !== novoTransportar) avisos.push('O saldo credor a transportar mudou: o saldo credor anterior do mês seguinte também precisa ser ajustado.');
  }
  if (!opcoes.retificadora) avisos.push('O arquivo continua marcado como original (0000). Se o original já foi transmitido, gere como retificadora.');

  return { texto: linhas.join(eol) + eol, inseridas, alteradas, apuracao, avisos };
}

// Conferência estrutural do arquivo gerado (contagens e débitos) — não substitui o PVA.
export function conferirArquivo(texto: string): { item: string; ok: boolean; detalhe: string }[] {
  const linhas = texto.split(/\r?\n/).filter((l) => l.startsWith('|'));
  const conta = new Map<string, number>();
  for (const l of linhas) {
    const reg = l.split('|')[1];
    conta.set(reg, (conta.get(reg) ?? 0) + 1);
  }
  const campo = (prefixo: string, k: number) => Number(linhas.find((l) => l.startsWith(prefixo))?.split('|')[k] ?? NaN);
  const blocoC = linhas.filter((l) => l[1] === 'C').length;
  const errados9900 = linhas.filter((l) => l.startsWith('|9900|')).filter((l) => (conta.get(l.split('|')[2]) ?? 0) !== Number(l.split('|')[3])).map((l) => l.split('|')[2]);

  let somaC190 = 0;
  let somaDoc = 0;
  let docsErrados = 0;
  let doc: { oper: string; sit: string; icms: number; soma: number } | null = null;
  const fechar = () => {
    if (doc && doc.sit === '00' && Math.abs(doc.icms - doc.soma) > 1) docsErrados++;
    doc = null;
  };
  for (const l of linhas) {
    const c = l.split('|');
    if (c[1] === 'C100') {
      fechar();
      doc = { oper: c[2], sit: c[6], icms: centavos(numSped(c[22])), soma: 0 };
    } else if (c[1] === 'C190' && doc) {
      doc.soma += centavos(numSped(c[7]));
      if (doc.oper === '1') somaC190 += centavos(numSped(c[7]));
    } else if (c[1] === 'D190' || c[1] === 'C390' || c[1] === 'C490') {
      somaDoc += 0;
    } else if (!/^C1/.test(c[1])) fechar();
  }
  fechar();
  const debitosE110 = centavos(numSped(linhas.find((l) => l.startsWith('|E110|'))?.split('|')[2] ?? '0'));
  const d190Saida = (() => {
    let s = 0;
    let saida = false;
    for (const l of linhas) {
      const c = l.split('|');
      if (c[1] === 'D100') saida = c[2] === '1';
      else if (c[1] === 'D190' && saida) s += centavos(numSped(c[6]));
    }
    return s;
  })();

  return [
    { item: 'Total de linhas (9999)', ok: campo('|9999|', 2) === linhas.length, detalhe: `${campo('|9999|', 2)} informado · ${linhas.length} no arquivo` },
    { item: 'Linhas do bloco C (C990)', ok: campo('|C990|', 2) === blocoC, detalhe: `${campo('|C990|', 2)} informado · ${blocoC} no arquivo` },
    { item: 'Totalizadores por registro (9900)', ok: errados9900.length === 0, detalhe: errados9900.length ? `divergem: ${errados9900.join(', ')}` : 'todos conferem' },
    { item: 'ICMS de cada nota (C100 × C190)', ok: docsErrados === 0, detalhe: docsErrados ? `${docsErrados} nota(s) divergente(s)` : 'todas conferem' },
    { item: 'Débitos do E110 × ICMS das saídas', ok: Math.abs(debitosE110 - (somaC190 + d190Saida + somaDoc)) <= 1, detalhe: `E110 ${brl(reais(debitosE110))} · registros analíticos ${brl(reais(somaC190 + d190Saida))}` },
  ];
}
