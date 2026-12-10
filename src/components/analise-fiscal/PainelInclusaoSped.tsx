'use client';

import { useEffect, useMemo, useState } from 'react';
import ExcelJS from 'exceljs';
import { Download, FileCheck2 } from 'lucide-react';
import { analisarInclusao, bytesDeTexto, conferirArquivo, gerarSpedCorrigido, lerParticipantes, type ArquivoCorrigido, type DocInclusao } from '@/lib/conciliacao-sped/incluir';
import { conciliar, type Resultado } from '@/lib/conciliacao-sped/conciliar';
import { montarDocumentos, type LinhaRelatorioProtheus } from '@/lib/conciliacao-sped/relatorio';
import { lerEfdIcms } from '@/lib/efd-icms/parser';
import type { ArquivoEfd } from '@/lib/efd-icms/tipos';

const brl = (n: number) => n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function baixar(dados: Uint8Array, nome: string, tipo: string) {
  const url = URL.createObjectURL(new Blob([dados as BlobPart], { type: tipo }));
  const a = document.createElement('a');
  a.href = url;
  a.download = nome;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

type Gerado = { arquivo: ArquivoCorrigido; docs: DocInclusao[]; conferencia: { item: string; ok: boolean; detalhe: string }[]; nome: string; quando: Date };

async function relatorioAlteracoes(g: Gerado, usuario: string, original: string): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  const aba = (nome: string, colunas: [string, number][], linhas: (string | number)[][]) => {
    const ws = wb.addWorksheet(nome);
    ws.columns = colunas.map(([, width]) => ({ width }));
    colunas.forEach(([t], i) => {
      const c = ws.getRow(1).getCell(i + 1);
      c.value = t;
      c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF00753A' } };
    });
    linhas.forEach((l, i) =>
      l.forEach((v, k) => {
        const c = ws.getRow(i + 2).getCell(k + 1);
        c.value = v;
        if (typeof v === 'number') c.numFmt = '#,##0.00';
      })
    );
  };
  aba('Identificação', [['Item', 30], ['Conteúdo', 90]], [
    ['Aprovado por', usuario],
    ['Data e hora', g.quando.toLocaleString('pt-BR')],
    ['Arquivo original (não alterado)', original],
    ['Arquivo gerado', g.nome],
    ['Documentos incluídos', String(g.docs.length)],
    ['Validação', 'O arquivo precisa ser validado no PVA da EFD ICMS/IPI antes de transmitir.'],
    ...g.arquivo.avisos.map((a): [string, string] => ['Aviso', a]),
  ]);
  aba('Documentos incluídos', [['Operação', 10], ['Modelo', 8], ['Série', 8], ['Número', 12], ['Emissão', 12], ['Entrada/saída', 13], ['Participante', 40], ['Cód. participante', 18], ['Chave', 47], ['Valor', 14], ['Base ICMS', 14], ['ICMS', 14]],
    g.docs.map((d) => [d.oper === 'E' ? 'Entrada' : 'Saída', d.modelo, d.serie, d.numero, d.emissao.split('-').reverse().join('/'), d.dtES.split('-').reverse().join('/'), d.nome, d.codPart, d.chave, d.vlDoc, d.vlBc, d.vlIcms]));
  aba('Apuração antes e depois', [['Campo', 36], ['Antes', 18], ['Depois', 18], ['Diferença', 18]], g.arquivo.apuracao.map((a) => [a.campo, a.antes, a.depois, Math.round((a.depois - a.antes) * 100) / 100]));
  aba('Linhas alteradas', [['Registro', 18], ['Antes', 90], ['Depois', 90]], g.arquivo.alteradas.map((a) => [a.registro, a.antes, a.depois]));
  aba('Linhas inseridas', [['Documento', 22], ['Linha', 150]], g.arquivo.inseridas.flatMap((i) => i.linhas.map((l) => [i.documento, l])));
  aba('Conferência', [['Item', 40], ['Resultado', 12], ['Detalhe', 70]], g.conferencia.map((c) => [c.item, c.ok ? 'OK' : 'DIVERGE', c.detalhe]));
  return new Uint8Array(await wb.xlsx.writeBuffer());
}

export default function PainelInclusaoSped({
  sped,
  texto,
  selecionados,
  todos,
  documentos,
  usuario,
}: {
  sped: ArquivoEfd;
  texto: string;
  selecionados: Resultado[];
  todos: Resultado[];
  documentos: { nome: string; linhas: LinhaRelatorioProtheus[] }[];
  usuario: string;
}) {
  const [escolhas, setEscolhas] = useState<Record<string, string>>({});
  const [retificadora, setRetificadora] = useState(true);
  const [confirmado, setConfirmado] = useState(false);
  const [gerado, setGerado] = useState<Gerado | null>(null);
  const [gerando, setGerando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  const participantes = useMemo(() => lerParticipantes(texto), [texto]);
  const analise = useMemo(() => analisarInclusao(selecionados, todos, sped.cabecalho, participantes, escolhas), [selecionados, todos, sped, participantes, escolhas]);
  const previa = useMemo(() => {
    if (analise.aptos.length === 0) return null;
    try {
      return gerarSpedCorrigido(texto, analise.aptos, { retificadora });
    } catch (e) {
      return e instanceof Error ? e.message : 'Falha ao montar a prévia.';
    }
  }, [analise, texto, retificadora]);

  // qualquer mudança na seleção exige nova confirmação e invalida o arquivo já gerado
  const assinatura = analise.aptos.map((d) => `${d.chave}|${d.codPart}`).join(',') + retificadora;
  useEffect(() => {
    setConfirmado(false);
    setGerado(null);
    setErro(null);
  }, [assinatura]);

  const icms = analise.aptos.filter((d) => d.oper === 'S').reduce((s, d) => s + d.vlIcms, 0);
  const entradas = analise.aptos.filter((d) => d.oper === 'E').length;
  const valor = analise.aptos.reduce((s, d) => s + d.vlDoc, 0);

  async function gerar() {
    if (!confirmado || analise.aptos.length === 0) return;
    setGerando(true);
    setErro(null);
    await new Promise((r) => setTimeout(r, 30));
    try {
      const arquivo = gerarSpedCorrigido(texto, analise.aptos, { retificadora });
      const nome = `${sped.nomeArquivo.replace(/\.txt$/i, '')} - CORRIGIDO.txt`;
      const bytes = bytesDeTexto(arquivo.texto);
      // relê o arquivo gerado e concilia de novo: os documentos aprovados têm de aparecer como escriturados
      const relido = lerEfdIcms(new TextDecoder('windows-1252').decode(bytes), nome, bytes);
      const novo = conciliar(relido, montarDocumentos(documentos));
      const incluidos = new Set(analise.aptos.map((d) => d.chave));
      const conciliados = novo.resultados.filter((r) => incluidos.has(r.chave) && r.categoria === 'CONCILIADO').length;
      const conferencia = [
        ...conferirArquivo(arquivo.texto),
        { item: 'Documentos aprovados conciliados no novo arquivo', ok: conciliados === incluidos.size, detalhe: `${conciliados} de ${incluidos.size}` },
      ];
      const g: Gerado = { arquivo, docs: analise.aptos, conferencia, nome, quando: new Date() };
      setGerado(g);
      baixar(bytes, nome, 'text/plain');
      fetch('/api/analise-fiscal/conciliacao-sped', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ acao: 'GEROU_SPED_CORRIGIDO', arquivo: sped.nomeArquivo, documentos: analise.aptos.map((d) => `${d.modelo}-${Number(d.numero)}`), icms }),
      }).catch(() => {});
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Falha ao gerar o arquivo.');
    } finally {
      setGerando(false);
    }
  }

  return (
    <div className="card-surface p-5 space-y-4 border border-accent/40">
      <div>
        <h2 className="font-display font-semibold text-brand">Incluir no SPED Fiscal</h2>
        <p className="text-xs text-gray-500 mt-1">
          Entram os documentos <strong>emitidos pela própria empresa</strong>: saídas (NF-e e NFC-e) e entradas (NF-e própria, como a compra de produtor rural), com os registros C100 e C190. A apuração (E110 e E116) é recalculada quando há
          ICMS. Entradas de fornecedor continuam fora. O arquivo original não é alterado.
        </p>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
        <div className="border border-gray-100 rounded-lg px-3 py-2"><p className="text-[10px] uppercase text-gray-400">Aptos</p><p className="text-xl font-bold text-teal">{analise.aptos.length}</p><p className="text-[10px] text-gray-400">{entradas} entrada(s) · {analise.aptos.length - entradas} saída(s)</p></div>
        <div className="border border-gray-100 rounded-lg px-3 py-2"><p className="text-[10px] uppercase text-gray-400">Bloqueados</p><p className="text-xl font-bold text-amber-700">{analise.bloqueados.length}</p></div>
        <div className="border border-gray-100 rounded-lg px-3 py-2"><p className="text-[10px] uppercase text-gray-400">Valor dos aptos</p><p className="text-lg font-bold">R$ {brl(valor)}</p></div>
        <div className="border border-gray-100 rounded-lg px-3 py-2"><p className="text-[10px] uppercase text-gray-400">ICMS a debitar (saídas)</p><p className="text-lg font-bold">R$ {brl(icms)}</p></div>
      </div>

      {analise.bloqueados.length > 0 && (
        <details open className="text-xs">
          <summary className="cursor-pointer text-amber-800 font-medium">{analise.bloqueados.length} documento(s) não podem ser incluídos assim</summary>
          <div className="mt-2 max-h-56 overflow-auto border border-gray-100 rounded-lg">
            <table className="w-full">
              <tbody>
                {analise.bloqueados.map(({ resultado: r, motivo, faltaParticipante }) => (
                  <tr key={r.id} className="border-t border-gray-50 align-top">
                    <td className="px-2 py-1 whitespace-nowrap">{r.oper === 'E' ? 'Entrada' : 'Saída'} {r.modelo} · {r.numero}</td>
                    <td className="px-2 py-1">{r.nome}</td>
                    <td className="px-2 py-1 text-gray-600">
                      {motivo}
                      {faltaParticipante && (
                        <input
                          list="participantes-0150"
                          placeholder="Digite o nome e escolha o cadastro do 0150"
                          aria-label={`Participante da nota ${r.numero}`}
                          onChange={(e) => {
                            const p = participantes.find((x) => `${x.codigo} — ${x.nome}` === e.target.value);
                            if (p) setEscolhas((a) => ({ ...a, [r.id]: p.codigo }));
                          }}
                          className="block mt-1 border border-gray-300 rounded px-2 py-1 w-80"
                        />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <datalist id="participantes-0150">
            {participantes.map((p) => (
              <option key={p.codigo} value={`${p.codigo} — ${p.nome}`} />
            ))}
          </datalist>
        </details>
      )}

      {typeof previa === 'string' && <p className="text-sm text-red-600">{previa}</p>}

      {previa && typeof previa !== 'string' && (
        <>
          <div>
            <p className="text-sm font-semibold text-gray-700 mb-1">Apuração do ICMS: antes e depois</p>
            <table className="text-xs border border-gray-100 w-full max-w-2xl">
              <thead className="bg-gray-50 text-gray-600">
                <tr><th className="px-3 py-1.5 text-left">Campo</th><th className="px-3 py-1.5 text-right">Antes</th><th className="px-3 py-1.5 text-right">Depois</th><th className="px-3 py-1.5 text-right">Diferença</th></tr>
              </thead>
              <tbody>
                {previa.apuracao.map((a) => (
                  <tr key={a.campo} className="border-t border-gray-50">
                    <td className="px-3 py-1">{a.campo}</td>
                    <td className="px-3 py-1 text-right">{brl(a.antes)}</td>
                    <td className="px-3 py-1 text-right font-medium">{brl(a.depois)}</td>
                    <td className={`px-3 py-1 text-right ${Math.abs(a.depois - a.antes) > 0.004 ? 'text-red-700' : 'text-gray-400'}`}>{brl(a.depois - a.antes)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {previa.avisos.length > 0 && (
            <ul className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-4 py-2 list-disc pl-8 space-y-0.5">
              {previa.avisos.map((a) => (
                <li key={a}>{a}</li>
              ))}
            </ul>
          )}
          <div className="space-y-2 text-sm">
            <label className="flex items-start gap-2 cursor-pointer">
              <input type="checkbox" checked={retificadora} onChange={(e) => setRetificadora(e.target.checked)} className="mt-1" />
              <span>Gerar como <strong>retificadora</strong> (registro 0000). Desmarque se o original ainda não foi transmitido.</span>
            </label>
            <label className="flex items-start gap-2 cursor-pointer">
              <input type="checkbox" checked={confirmado} onChange={(e) => setConfirmado(e.target.checked)} className="mt-1" />
              <span>
                <strong>Eu, {usuario}, aprovo a inclusão destes {analise.aptos.length} documento(s)</strong> e confirmo que consultei na SEFAZ que estão <strong>autorizados</strong> (não cancelados, denegados nem inutilizados).
              </span>
            </label>
            <button onClick={gerar} disabled={!confirmado || gerando} className="inline-flex items-center gap-1.5 bg-accent text-white rounded-lg px-4 py-2 text-sm font-medium disabled:opacity-40">
              <FileCheck2 size={16} /> {gerando ? 'Gerando…' : 'Gerar SPED corrigido'}
            </button>
          </div>
        </>
      )}
      {erro && <p className="text-sm text-red-600">{erro}</p>}

      {gerado && (
        <div className="border border-teal/40 rounded-lg p-3 space-y-2 text-xs">
          <p className="text-sm font-semibold text-teal">Arquivo gerado: {gerado.nome}</p>
          <ul className="space-y-0.5">
            {gerado.conferencia.map((c) => (
              <li key={c.item} className={c.ok ? 'text-gray-600' : 'text-red-700 font-medium'}>
                {c.ok ? '✔' : '✖'} {c.item}: {c.detalhe}
              </li>
            ))}
          </ul>
          <p className="text-amber-800">
            Essa conferência é só de contagens e somas. <strong>O arquivo ainda precisa ser validado no PVA da EFD ICMS/IPI</strong> antes de transmitir.
          </p>
          <div className="flex flex-wrap gap-2">
            <button onClick={() => baixar(bytesDeTexto(gerado.arquivo.texto), gerado.nome, 'text/plain')} className="inline-flex items-center gap-1.5 border border-brand text-brand rounded-lg px-3 py-1.5">
              <Download size={14} /> SPED corrigido (.txt)
            </button>
            <button
              onClick={async () => baixar(await relatorioAlteracoes(gerado, usuario, sped.nomeArquivo), `ALTERACOES_SPED_${sped.ym.slice(4)}-${sped.ym.slice(0, 4)}.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')}
              className="inline-flex items-center gap-1.5 border border-brand text-brand rounded-lg px-3 py-1.5"
            >
              <Download size={14} /> Relatório das alterações (Excel)
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
