import { NextRequest, NextResponse } from 'next/server';
import { getSession, logActivity } from '@/lib/auth';
import { canAccess } from '@/lib/permissions';

// A conciliação SPED × Protheus roda inteira no navegador (arquivos grandes não sobem para o servidor);
// esta rota só registra a atividade — inclusive quem aprovou documentos para inclusão no SPED.
export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session || !session.currentCompanyId) {
    return NextResponse.json({ error: 'Não autenticado.' }, { status: 401 });
  }
  if (!canAccess(session.currentRole, 'analiseFiscal')) {
    return NextResponse.json({ error: 'Sem permissão para este módulo.' }, { status: 403 });
  }
  const body = await req.json().catch(() => null);
  if (body?.acao === 'GEROU_SPED_CORRIGIDO') {
    const documentos = Array.isArray(body.documentos) ? body.documentos.map((d: unknown) => String(d).slice(0, 20)) : [];
    await logActivity(
      session.id,
      'APROVOU_INCLUSAO_SPED',
      `${String(body.arquivo || 'arquivo').slice(0, 100)} — ${documentos.length} documento(s), ICMS ${(Number(body.icms) || 0).toFixed(2)}: ${documentos.join(', ')}`.slice(0, 1900),
      session.currentCompanyId
    );
    return NextResponse.json({ ok: true });
  }
  await logActivity(
    session.id,
    'CONCILIOU_SPED_PROTHEUS',
    `${String(body?.arquivo || 'arquivo').slice(0, 120)} — ausentes no SPED: ${Number(body?.ausentes) || 0}, divergentes: ${Number(body?.divergentes) || 0}`,
    session.currentCompanyId
  );
  return NextResponse.json({ ok: true });
}
