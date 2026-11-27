// TICKET #103 — Manutenção Adaptativa: configuração via ambiente (12-Factor App)
import 'dotenv/config'; // carrega o .env local (em produção as variáveis vêm da nuvem/Docker)
import { app } from './app';

const PORT = Number(process.env.PORT) || 3000;

const server = app.listen(PORT, () => {
  console.log(`[ReservaPro API] Rodando na porta ${PORT} (ambiente: ${process.env.NODE_ENV || 'development'})`);
});

// Graceful Shutdown: para de aceitar conexões novas, termina as que estão em andamento e sai.
function encerrar(sinal: NodeJS.Signals) {
  console.log(`Recebido ${sinal}. Encerrando servidor graciosamente...`);

  server.close(() => {
    console.log('Conexões finalizadas. Até logo!');
    process.exit(0);
  });

  // Se alguma conexão travar, força a saída em 8 s — antes do SIGKILL
  // que o Docker envia após 10 s por padrão no "docker stop"
  setTimeout(() => {
    console.error('Tempo esgotado ao encerrar. Forçando saída.');
    process.exit(1);
  }, 8_000).unref();
}

process.on('SIGTERM', encerrar);
process.on('SIGINT', encerrar);
