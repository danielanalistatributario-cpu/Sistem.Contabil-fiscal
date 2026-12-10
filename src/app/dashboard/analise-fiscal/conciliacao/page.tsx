'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, ChevronDown, ChevronRight, Download, FileText } from 'lucide-react';
import { lerEfdIcms } from '@/lib/efd-icms/parser';
import type { ArquivoEfd } from '@/lib/efd-icms/tipos';
import { lerRelatorioProtheus, montarDocumentos, type DocRelatorio, type LinhaRelatorioProtheus } from '@/lib/conciliacao-sped/relatorio';
import { conciliar, ROTULO_CATEGORIA, type Categoria, type Resultado, type Resumo } from '@/lib/conciliacao-sped/conciliar';
import { gerarExcelConciliacao, gerarPdfConciliacao } from '@/lib/conciliacao-sped/exportar';
import { textoDeBytes } from '@/lib/conciliacao-sped/incluir';
import PainelInclusao from '@/components/analise-fiscal/PainelInclusaoSped';

const POR_PAGINA = 100;
const ABAS: Categoria[] = ['AUSENTE_SPED', 'DIVERGENTE', 'AUSENTE_RELATORIO', 'NAO_ESPERADO', 'CONCILIADO'];
const COR: Record<Categoria, string> = { AUSENTE_SPED: 'text-red-700', DIVERGENTE: 'text-amber-700', AUSENTE_RELATORIO: 'text-sky-700', NAO_ESPERADO: 'text-gray-600', CONCILIADO: 'text-teal' };
const AJUDA: Record<Categoria, string> = {
  AUSENTE_SPED: 'Estão nos relatórios do Protheus e não no SPED. Confira se foram autorizados e selecione os que deveriam ter sido escriturados.',
  DIVERGENTE: 'Encontrados nos dois lados, com diferença de valor, CFOP, data, modelo/série, CNPJ, situação ou possível duplicidade.',
  AUSENTE_RELATORIO: 'Escriturados no SPED e não encontrados nos relatórios importados.',
  NAO_ESPERADO: 'Estão nos relatórios, mas em regra não vão ao SPED Fiscal: modelo 00, serviço (CFOP x933), fora do período ou de outro CNPJ.',
  CONCILIADO: 'Presentes nos dois lados e sem divergência.',
};
const brl = (n: number) => n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dataBr = (iso: string | null) => (iso ? iso.split('-').reverse().join('/') : '—');
const esperar = () => new Promise<void>((r) => setTimeout(r, 30));

function baixar(dados: Uint8Array, nome: string) {
  const url = URL.createObjectURL(new Blob([dados as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = nome;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export default function ConciliacaoSpedPage() {
  const [usuario, setUsuario] = useState('Usuário');
  const [sped, setSped] = useState<ArquivoEfd | null>(null);
  // texto do arquivo byte a byte (para gerar a cópia corrigida sem alterar o que não muda)
  const [spedTexto, setSpedTexto] = useState('');
  const [relatorios, setRelatorios] = useState<{ nome: string; linhas: LinhaRelatorioProtheus[] }[]>([]);
  const [lendo, setLendo] = useState<string | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [saida, setSaida] = useState<{ resultados: Resultado[]; resumo: Resumo } | null>(null);
  const [aba, setAba] = useState<Categoria>('AUSENTE_SPED');
  const [oper, setOper] = useState('');
  const [modelo, setModelo] = useState('');
  const [busca, setBusca] = useState('');
  const [pagina, setPagina] = useState(0);
  const [aberto, setAberto] = useState<string | null>(null);
  const [selecionados, setSelecionados] = useState<Set<string>>(new Set());
  const [gerando, setGerando] = useState<'excel' | 'pdf' | null>(null);

  useEffect(() => {
    fetch('/api/auth/me')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setUsuario(d?.user?.name || d?.user?.email || 'Usuário'))
      .catch(() => {});
  }, []);

  function limparResultado() {
    setSaida(null);
    setSelecionados(new Set());
    setAberto(null);
    setPagina(0);
  }

  async function lerSped(f: File | undefined) {
    if (!f) return;
    setErro(null);
    limparResultado();
    setLendo(`Lendo ${f.name}…`);
    await esperar();
    try {
      const bytes = await f.arrayBuffer();
      const arq = lerEfdIcms(new TextDecoder('windows-1252').decode(bytes), f.name, new Uint8Array(bytes));
      const falha = arq.alertas.find((a) => a.nivel === 'erro');
      if (falha) throw new Error(falha.mensagem);
      setSped(arq);
      setSpedTexto(textoDeBytes(new Uint8Array(bytes)));
    } catch (e) {
      setSped(null);
      setErro(e instanceof Error ? e.message : 'Não foi possível ler o SPED.');
    } finally {
      setLendo(null);
    }
  }

  async function lerRelatorios(files: File[]) {
    if (files.length === 0) return;
    setErro(null);
    limparResultado();
    const novos: { nome: string; linhas: LinhaRelatorioProtheus[] }[] = [];
    try {
      for (const f of files) {
        setLendo(`Lendo ${f.name}… (arquivos grandes levam alguns segundos)`);
        await esperar();
        novos.push({ nome: f.name, linhas: lerRelatorioProtheus(await f.arrayBuffer(), f.name) });
      }
      setRelatorios((atual) => [...atual.filter((a) => !novos.some((n) => n.nome === a.nome)), ...novos]);
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Não foi possível ler o relatório.');
    } finally {
      setLendo(null);
    }
  }

  async function executar() {
    if (!sped || relatorios.length === 0) return;
    setErro(null);
    setLendo('Conciliando…');
    await esperar();
    try {
      const docs: DocRelatorio[] = montarDocumentos(relatorios);
      const r = conciliar(sped, docs);
      limparResultado();
      setSaida(r);
      setAba('AUSENTE_SPED');
      fetch('/api/analise-fiscal/conciliacao-sped', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ arquivo: sped.nomeArquivo, ausentes: r.resumo.porCategoria.AUSENTE_SPED.docs, divergentes: r.resumo.porCategoria.DIVERGENTE.docs }),
      }).catch(() => {});
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Falha na conciliação.');
    } finally {
      setLendo(null);
    }
  }

  const daAba = useMemo(() => saida?.resultados.filter((r) => r.categoria === aba) ?? [], [saida, aba]);
  const modelos = useMemo(() => [...new Set(daAba.map((r) => r.modelo))].sort(), [daAba]);
  const filtrados = useMemo(() => {
    const q = busca.trim().toLowerCase();
    return daAba.filter((r) => (!oper || r.oper === oper) && (!modelo || r.modelo === modelo) && (!q || [r.numero, r.chave, r.nome, r.cnpjCpf, r.cfops.join(' ')].some((x) => x.toLowerCase().includes(q))));
  }, [daAba, oper, modelo, busca]);
  const paginas = Math.max(1, Math.ceil(filtrados.length / POR_PAGINA));
  const pg = Math.min(pagina, paginas - 1);
  const marcaveis = aba === 'AUSENTE_SPED';
  const selecao = saida?.resultados.filter((r) => selecionados.has(r.id)) ?? [];
  const todosMarcados = marcaveis && filtrados.length > 0 && filtrados.every((r) => selecionados.has(r.id));

  function alternar(ids: string[], marcar: boolean) {
    setSelecionados((atual) => {
      const novo = new Set(atual);
      for (const id of ids) marcar ? novo.add(id) : novo.delete(id);
      return novo;
    });
  }

  async function exportar(tipo: 'excel' | 'pdf') {
    if (!saida || !sped) return;
    setGerando(tipo);
    await esperar();
    try {
      const c = sped.cabecalho;
      const dados = {
        resultados: saida.resultados,
        resumo: saida.resumo,
        selecionados,
        usuario,
        meta: { empresa: { nome: c.nome, cnpj: c.cnpj, ie: c.ie, uf: c.uf }, periodo: `${dataBr(c.dtIni)} a ${dataBr(c.dtFim)}`, titulo: 'Conciliação SPED Fiscal × relatórios do Protheus' },
        arquivos: [sped.nomeArquivo, ...relatorios.map((r) => r.nome)],
        nomeBase: `CONCILIACAO_SPED_${c.cnpj}_${sped.ym.slice(4)}-${sped.ym.slice(0, 4)}`,
      };
      if (tipo === 'excel') baixar(await gerarExcelConciliacao(dados), `${dados.nomeBase}.xlsx`);
      else await gerarPdfConciliacao(dados);
    } catch {
      setErro('Falha ao gerar o relatório.');
    } finally {
      setGerando(null);
    }
  }

  const resumo = saida?.resumo;

  return (
    <div className="space-y-6">
      <Link href="/dashboard/analise-fiscal" className="flex items-center gap-1.5 text-sm text-gray-500 hover:text-brand transition-colors w-fit">
        <ArrowLeft size={15} />
        Análise e Apuração Fiscal
      </Link>
      <div>
        <h1 className="text-2xl font-display font-semibold text-brand">Conciliação SPED Fiscal × Protheus</h1>
        <p className="text-gray-500 text-sm mt-1">
          Confronta o SPED Fiscal com os relatórios de entradas e saídas e aponta o que ficou de fora e o que diverge. Os arquivos são lidos no seu navegador e o SPED não é alterado.
        </p>
      </div>

      <div className="card-surface p-5 space-y-4">
        <div className="grid md:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-gray-600 mb-1" htmlFor="arq-sped">1. SPED Fiscal (EFD ICMS/IPI, .txt)</label>
            <input id="arq-sped" type="file" accept=".txt" disabled={!!lendo} onChange={(e) => lerSped(e.target.files?.[0])} className="text-sm" />
            {sped && (
              <p className="text-xs text-teal mt-1">
                ✔ {sped.cabecalho.nome} — CNPJ {sped.cabecalho.cnpj} — {dataBr(sped.cabecalho.dtIni)} a {dataBr(sped.cabecalho.dtFim)} ({sped.docs.length.toLocaleString('pt-BR')} documentos)
              </p>
            )}
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-600 mb-1" htmlFor="arq-rel">2. Relatórios “NF-e de Entrada e Saída” do Protheus (.xlsx)</label>
            <input id="arq-rel" type="file" accept=".xlsx,.xls" multiple disabled={!!lendo} onChange={(e) => lerRelatorios(Array.from(e.target.files ?? []))} className="text-sm" />
            {relatorios.map((r) => (
              <p key={r.nome} className="text-xs text-teal mt-1">
                ✔ {r.nome} — {r.linhas.length.toLocaleString('pt-BR')} linhas ({r.linhas.some((l) => l.cab.oper === 'E') ? 'entradas' : ''}
                {r.linhas.some((l) => l.cab.oper === 'E') && r.linhas.some((l) => l.cab.oper === 'S') ? ' e ' : ''}
                {r.linhas.some((l) => l.cab.oper === 'S') ? 'saídas' : ''}){' '}
                <button onClick={() => { setRelatorios((a) => a.filter((x) => x.nome !== r.nome)); limparResultado(); }} className="text-gray-400 underline">remover</button>
              </p>
            ))}
          </div>
        </div>
        <div className="flex items-center gap-3">
          <button onClick={executar} disabled={!sped || relatorios.length === 0 || !!lendo} className="bg-accent text-white rounded-lg px-4 py-2 text-sm font-medium disabled:opacity-50">
            Conciliar
          </button>
          {lendo && <span className="text-sm text-brand">{lendo}</span>}
        </div>
        {erro && <p className="text-sm text-red-600 bg-red-50 border border-red-100 rounded-lg px-3 py-2">{erro}</p>}
      </div>

      {saida && resumo && (
        <>
          {(!resumo.operacoes.entrada || !resumo.operacoes.saida) && (
            <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
              Só foi importado relatório de {resumo.operacoes.entrada ? 'entradas' : 'saídas'}: os documentos de {resumo.operacoes.entrada ? 'saída' : 'entrada'} do SPED não foram conferidos.
            </p>
          )}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <div className="card-surface px-4 py-3">
              <p className="text-[10px] uppercase tracking-wide text-gray-400">Conciliação</p>
              <p className="text-2xl font-bold text-brand">{resumo.percentual === null ? '—' : `${(resumo.percentual * 100).toFixed(1).replace('.', ',')}%`}</p>
              <p className="text-[11px] text-gray-500">
                {resumo.docsRelatorio.toLocaleString('pt-BR')} docs nos relatórios · {resumo.docsSped.toLocaleString('pt-BR')} no SPED
              </p>
            </div>
            {(['AUSENTE_SPED', 'DIVERGENTE', 'AUSENTE_RELATORIO'] as Categoria[]).map((c) => (
              <button key={c} onClick={() => { setAba(c); setPagina(0); setModelo(''); }} className="card-surface px-4 py-3 text-left hover:shadow-glow">
                <p className="text-[10px] uppercase tracking-wide text-gray-400">{ROTULO_CATEGORIA[c]}</p>
                <p className={`text-2xl font-bold ${COR[c]}`}>{resumo.porCategoria[c].docs.toLocaleString('pt-BR')}</p>
                <p className="text-[11px] text-gray-500">R$ {brl(resumo.porCategoria[c].valor)}</p>
              </button>
            ))}
          </div>

          <div className="card-surface p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap gap-1">
                {ABAS.map((c) => (
                  <button key={c} onClick={() => { setAba(c); setPagina(0); setModelo(''); }} className={`text-xs rounded-full px-3 py-1.5 border ${aba === c ? 'bg-brand text-white border-brand' : 'border-gray-200 text-gray-600'}`}>
                    {ROTULO_CATEGORIA[c]} ({resumo.porCategoria[c].docs.toLocaleString('pt-BR')})
                  </button>
                ))}
              </div>
              <div className="flex gap-2">
                <button onClick={() => exportar('excel')} disabled={!!gerando} className="inline-flex items-center gap-1.5 text-sm border border-brand text-brand rounded-lg px-3 py-1.5 disabled:opacity-40">
                  <Download size={15} /> {gerando === 'excel' ? 'Gerando…' : 'Excel'}
                </button>
                <button onClick={() => exportar('pdf')} disabled={!!gerando} className="inline-flex items-center gap-1.5 text-sm bg-brand text-white rounded-lg px-3 py-1.5 disabled:opacity-40">
                  <FileText size={15} /> {gerando === 'pdf' ? 'Gerando…' : 'PDF'}
                </button>
              </div>
            </div>
            <p className="text-xs text-gray-500">{AJUDA[aba]}</p>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              <select value={oper} onChange={(e) => { setOper(e.target.value); setPagina(0); }} className="border border-gray-300 rounded-lg px-2 py-1.5">
                <option value="">Entradas e saídas</option>
                <option value="E">Entradas</option>
                <option value="S">Saídas</option>
              </select>
              <select value={modelo} onChange={(e) => { setModelo(e.target.value); setPagina(0); }} className="border border-gray-300 rounded-lg px-2 py-1.5">
                <option value="">Todos os modelos</option>
                {modelos.map((m) => (
                  <option key={m} value={m}>
                    Modelo {m}
                    {m === '65' ? ' (cupom NFC-e)' : m === '55' ? ' (NF-e)' : m === '57' ? ' (CT-e)' : ''}
                  </option>
                ))}
              </select>
              <input value={busca} onChange={(e) => { setBusca(e.target.value); setPagina(0); }} placeholder="Número, chave, nome, CNPJ ou CFOP" className="border border-gray-300 rounded-lg px-2 py-1.5 w-72" />
              <span className="text-gray-400">{filtrados.length.toLocaleString('pt-BR')} documento(s) · R$ {brl(filtrados.reduce((s, r) => s + r.valor, 0))}</span>
            </div>

            {selecao.length > 0 && (
              <p className="text-xs bg-lime/10 border border-lime/60 rounded-lg px-3 py-2">
                <strong>{selecao.length}</strong> documento(s) selecionado(s) para inclusão · R$ {brl(selecao.reduce((s, r) => s + r.valor, 0))} · ICMS R$ {brl(selecao.reduce((s, r) => s + r.valorIcms, 0))}.
                A seleção vai para o Excel e o PDF com o seu nome. <strong>O SPED original não é alterado.</strong>{' '}
                <button onClick={() => setSelecionados(new Set())} className="underline text-gray-500">limpar seleção</button>
              </p>
            )}

            <div className="overflow-x-auto border border-gray-100 rounded-lg">
              <table className="w-full text-xs">
                <thead className="bg-gray-50 text-gray-600">
                  <tr>
                    <th className="px-2 py-2 w-8">
                      {marcaveis && <input type="checkbox" aria-label="Selecionar todos os filtrados" checked={todosMarcados} onChange={(e) => alternar(filtrados.map((r) => r.id), e.target.checked)} />}
                    </th>
                    <th className="px-2 py-2 text-left">Op.</th>
                    <th className="px-2 py-2 text-left">Mod.</th>
                    <th className="px-2 py-2 text-left">Número / série</th>
                    <th className="px-2 py-2 text-left">Emissão</th>
                    <th className="px-2 py-2 text-left">Participante</th>
                    <th className="px-2 py-2 text-left">CFOP</th>
                    <th className="px-2 py-2 text-right">Relatório</th>
                    <th className="px-2 py-2 text-right">SPED</th>
                    <th className="px-2 py-2 text-right">ICMS</th>
                    <th className="px-2 py-2 text-left">Observação</th>
                  </tr>
                </thead>
                <tbody>
                  {filtrados.slice(pg * POR_PAGINA, (pg + 1) * POR_PAGINA).map((r) => (
                    <Linha key={r.id} r={r} marcavel={marcaveis} marcado={selecionados.has(r.id)} aberto={aberto === r.id} onMarcar={(v) => alternar([r.id], v)} onAbrir={() => setAberto(aberto === r.id ? null : r.id)} />
                  ))}
                  {filtrados.length === 0 && (
                    <tr>
                      <td colSpan={11} className="px-3 py-6 text-center text-gray-400">Nenhum documento neste filtro.</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            <div className="flex items-center gap-3 text-xs text-gray-500">
              <button onClick={() => setPagina(Math.max(0, pg - 1))} disabled={pg === 0} className="border border-gray-300 rounded px-2 py-1 disabled:opacity-40">‹ Anterior</button>
              <span>Página {pg + 1} de {paginas}</span>
              <button onClick={() => setPagina(Math.min(paginas - 1, pg + 1))} disabled={pg >= paginas - 1} className="border border-gray-300 rounded px-2 py-1 disabled:opacity-40">Próxima ›</button>
            </div>
          </div>
          {selecao.length > 0 && sped && (
            <PainelInclusao sped={sped} texto={spedTexto} selecionados={selecao} todos={saida.resultados} documentos={relatorios} usuario={usuario} />
          )}
        </>
      )}
    </div>
  );
}

function Linha({ r, marcavel, marcado, aberto, onMarcar, onAbrir }: { r: Resultado; marcavel: boolean; marcado: boolean; aberto: boolean; onMarcar: (v: boolean) => void; onAbrir: () => void }) {
  const obs = [...r.divergencias.map((d) => `${d.tipo}: ${d.texto}`), r.motivo].filter(Boolean).join(' | ');
  return (
    <>
      <tr className={`border-t border-gray-50 align-top ${marcado ? 'bg-lime/10' : ''}`}>
        <td className="px-2 py-1.5 whitespace-nowrap">
          {marcavel ? (
            <input type="checkbox" aria-label={`Selecionar ${r.numero}`} checked={marcado} onChange={(e) => onMarcar(e.target.checked)} />
          ) : null}
        </td>
        <td className="px-2 py-1.5">{r.oper === 'E' ? 'Entrada' : 'Saída'}</td>
        <td className="px-2 py-1.5">{r.modelo}</td>
        <td className="px-2 py-1.5 whitespace-nowrap">
          <button onClick={onAbrir} className="inline-flex items-center gap-1 text-brand" title="Ver os dados completos">
            {aberto ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            <span className="font-mono">{r.numero}</span> / {r.serie || '—'}
          </button>
        </td>
        <td className="px-2 py-1.5 whitespace-nowrap">{dataBr(r.emissao)}</td>
        <td className="px-2 py-1.5 max-w-[220px] truncate" title={r.nome}>{r.nome || '—'}</td>
        <td className="px-2 py-1.5">{r.cfops.join(', ')}</td>
        <td className="px-2 py-1.5 text-right">{r.relatorio ? brl(r.valor) : '—'}</td>
        <td className="px-2 py-1.5 text-right">{r.valorSped === null ? '—' : brl(r.valorSped)}</td>
        <td className="px-2 py-1.5 text-right">{brl(r.valorIcms)}</td>
        <td className="px-2 py-1.5 max-w-[360px] text-gray-500">{obs}</td>
      </tr>
      {aberto && (
        <tr className="bg-gray-50/60">
          <td />
          <td colSpan={10} className="px-2 py-3 space-y-2">
            <p className="text-gray-600">
              <strong>Chave:</strong> <span className="font-mono">{r.chave || 'sem chave'}</span> · <strong>CNPJ/CPF:</strong> {r.cnpjCpf || '—'}
              {r.relatorio && <> · <strong>Entrada/saída:</strong> {dataBr(r.relatorio.data)} · <strong>Arquivo:</strong> {r.relatorio.arquivo}</>}
              {r.cruzadoPor && <> · <strong>Cruzado por:</strong> {r.cruzadoPor === 'chave' ? 'chave de acesso' : 'número, série e CNPJ'}</>}
            </p>
            {r.relatorio && (
              <table className="w-full text-[11px] border border-gray-200 bg-white">
                <thead className="text-gray-500">
                  <tr>
                    {['Item', 'Produto', 'NCM', 'TES', 'CFOP', 'CST ICMS', 'Qtde', 'Unitário', 'Total', 'Base ICMS', 'Alíq.', 'ICMS'].map((t) => (
                      <th key={t} className="px-2 py-1 text-left">{t}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {r.relatorio.itens.slice(0, 200).map((i, k) => (
                    <tr key={k} className="border-t border-gray-100">
                      <td className="px-2 py-0.5">{i.item}</td>
                      <td className="px-2 py-0.5">{i.produto}</td>
                      <td className="px-2 py-0.5">{i.ncm}</td>
                      <td className="px-2 py-0.5">{i.tes}</td>
                      <td className="px-2 py-0.5">{i.cfop}</td>
                      <td className="px-2 py-0.5">{i.cstIcms}</td>
                      <td className="px-2 py-0.5">{i.qtde.toLocaleString('pt-BR')}</td>
                      <td className="px-2 py-0.5">{brl(i.unitario)}</td>
                      <td className="px-2 py-0.5">{i.total === null ? 'em branco' : brl(i.total)}</td>
                      <td className="px-2 py-0.5">{brl(i.baseIcms)}</td>
                      <td className="px-2 py-0.5">{i.aliqIcms.toLocaleString('pt-BR')}</td>
                      <td className="px-2 py-0.5">{brl(i.valorIcms)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {r.sped && (
              <p className="text-gray-600">
                <strong>No SPED ({r.sped.reg}):</strong> situação {r.sped.sit} · valor {brl(r.sped.vlDoc)} ·{' '}
                {r.sped.linhas.map((l) => `CFOP ${l.cfop} CST ${l.cst} alíq. ${l.aliq}: ${brl(l.vlOpr)} (ICMS ${brl(l.vlIcms)})`).join(' · ') || 'sem registro analítico'}
              </p>
            )}
          </td>
        </tr>
      )}
    </>
  );
}
