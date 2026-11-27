import express, { NextFunction, Request, Response } from 'express';

export const app = express();

// Segurança: não expõe "X-Powered-By: Express" e limita o tamanho do corpo (anti-DoS)
app.disable('x-powered-by');
app.use(express.json({ limit: '10kb' }));

export const VERSAO = '1.0.0';
export const CUPOM_PROMOCIONAL = 'UNIVERTIX10';
export const VALOR_CUPOM = 50;
export const TAXA_ALTA_TEMPORADA = 0.1;
export const ERRO_VALIDACAO = 'Dados de reserva inválidos. Verifique os campos enviados.';

// Banco de dados em memória simulado
interface Reserva {
  id: string;
  cliente: string;
  dias: number;
  valorDiaria: number;
  altaTemporada: boolean;
  subtotal: number;
  taxaAltaTemporada: number;
  desconto: number;
  total: number;
}

interface DadosReserva {
  cliente: string;
  dias: number;
  valorDiaria: number;
  cupom?: string;
  altaTemporada: boolean;
}

const reservasDB: Reserva[] = [];

/** Arredonda para centavos, evitando lixo de ponto flutuante (ex.: 299.70000000000005). */
const arredondar = (valor: number): number => Math.round(valor * 100) / 100;

// ---------------------------------------------------------------------
// TICKET #102 — Manutenção Corretiva / OWASP: validação estrita + sanitização
// ---------------------------------------------------------------------
/**
 * Valida o corpo da requisição SEM coerção de tipos.
 * Retorna os dados já sanitizados, ou null se algo for inválido.
 */
export function validarReserva(body: unknown): DadosReserva | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
  const { cliente, dias, valorDiaria, cupom, altaTemporada } = body as Record<string, unknown>;

  // cliente: string obrigatória, mínimo 3 caracteres (após remover espaços e caracteres de controle)
  if (typeof cliente !== 'string') return null;
  const clienteSanitizado = cliente.replace(/[\u0000-\u001F\u007F]/g, '').trim();
  if (clienteSanitizado.length < 3 || clienteSanitizado.length > 100) return null;

  // dias: number inteiro, 0 < dias <= 30
  if (typeof dias !== 'number' || !Number.isInteger(dias) || dias <= 0 || dias > 30) return null;

  // valorDiaria: number finito, >= 50
  if (typeof valorDiaria !== 'number' || !Number.isFinite(valorDiaria) || valorDiaria < 50) return null;

  // Campos opcionais: se vierem, precisam ter o tipo certo
  if (cupom !== undefined && typeof cupom !== 'string') return null;
  if (altaTemporada !== undefined && typeof altaTemporada !== 'boolean') return null;

  return {
    cliente: clienteSanitizado,
    dias,
    valorDiaria,
    cupom,
    altaTemporada: altaTemporada === true
  };
}

/** Middleware que barra a requisição com HTTP 400 antes de chegar na regra de negócio. */
function validarReservaMiddleware(req: Request, res: Response, next: NextFunction) {
  const dados = validarReserva(req.body);
  if (!dados) {
    res.status(400).json({ erro: ERRO_VALIDACAO });
    return;
  }
  res.locals.dados = dados;
  next();
}

// ---------------------------------------------------------------------
// Regra de negócio (TICKET #104 — Manutenção Aperfeiçoadora: alta temporada)
// ---------------------------------------------------------------------
export function calcularValores({ dias, valorDiaria, cupom, altaTemporada }: DadosReserva) {
  const subtotal = arredondar(dias * valorDiaria);

  // Acréscimo de 10% sobre o subtotal, ANTES dos descontos
  const taxaAltaTemporada = altaTemporada ? arredondar(subtotal * TAXA_ALTA_TEMPORADA) : 0;
  const baseComTaxa = subtotal + taxaAltaTemporada;

  // Desconto por volume de dias, aplicado sobre a base já com a taxa
  let percentual = 0;
  if (dias >= 4 && dias <= 10) {
    percentual = 0.05;
  } else if (dias > 10) {
    percentual = 0.1;
  }
  const desconto = arredondar(baseComTaxa * percentual);

  let total = baseComTaxa - desconto;
  if (cupom === CUPOM_PROMOCIONAL) {
    total = Math.max(0, total - VALOR_CUPOM);
  }

  return { subtotal, taxaAltaTemporada, desconto, total: arredondar(total) };
}

// ---------------------------------------------------------------------
// TICKET #101 — Manutenção Preventiva: Health Check para load balancer / orquestrador
// ---------------------------------------------------------------------
app.get('/health', (_req: Request, res: Response) => {
  res.status(200).json({
    status: 'UP',
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
    versao: VERSAO,
    ambiente: process.env.NODE_ENV || 'development'
  });
});

// Rota de criação e cálculo de reserva
app.post('/api/reservas', validarReservaMiddleware, (_req: Request, res: Response) => {
  const dados: DadosReserva = res.locals.dados;
  const valores = calcularValores(dados);

  const novaReserva: Reserva = {
    id: String(reservasDB.length + 1),
    cliente: dados.cliente,
    dias: dados.dias,
    valorDiaria: dados.valorDiaria,
    altaTemporada: dados.altaTemporada,
    ...valores
  };

  reservasDB.push(novaReserva);

  res.status(201).json({
    mensagem: 'Reserva criada com sucesso!',
    reserva: novaReserva
  });
});

// Listagem de reservas
app.get('/api/reservas', (_req: Request, res: Response) => {
  res.status(200).json(reservasDB);
});

// Rota inexistente → 404 em JSON (em vez da página HTML padrão)
app.use((_req: Request, res: Response) => {
  res.status(404).json({ erro: 'Rota não encontrada.' });
});

// Tratamento gracioso de falhas: JSON malformado, corpo grande demais ou erro inesperado.
// Nunca devolve stack trace ao cliente (OWASP: Security Misconfiguration).
// eslint-disable-next-line @typescript-eslint/no-unused-vars
app.use((err: Error & { status?: number; type?: string }, _req: Request, res: Response, _next: NextFunction) => {
  if (err.type === 'entity.parse.failed') {
    res.status(400).json({ erro: ERRO_VALIDACAO });
    return;
  }
  if (err.type === 'entity.too.large') {
    res.status(413).json({ erro: 'Corpo da requisição muito grande.' });
    return;
  }
  console.error('[ReservaPro API] Erro inesperado:', err.message);
  res.status(500).json({ erro: 'Erro interno do servidor.' });
});
