# ReservaPro API – Lab de Manutenção de Software, Cloud Native e Docker

## Estrutura

```
lab-reserva-nuvem/
├── src/
│   ├── app.ts          ← tickets #101 (health), #102 (validação), #104 (alta temporada)
│   └── server.ts       ← ticket #103 (PORT via env, dotenv, graceful shutdown)
├── Dockerfile          ← multi-stage (builder → runner), usuário não-root, HEALTHCHECK
├── docker-compose.yml
├── .dockerignore
├── .env.example        ← copie para .env (o .env não vai pro Git nem pra imagem)
├── tsconfig.json
├── package.json
├── ARQUITETURA.md      ← respostas da Fase 3
└── README.md
```

## O que foi feito em cada ticket

| Ticket | Tipo | Implementação |
|---|---|---|
| #101 | Preventiva | `GET /health` → `{ status, uptime, timestamp, versao, ambiente }` |
| #102 | Corretiva / OWASP | Middleware `validarReservaMiddleware` com validação **estrita, sem coerção**: `cliente` é string com 3 a 100 caracteres (sem espaços nas pontas e sem caracteres de controle), `dias` é inteiro de 1 a 30, `valorDiaria` é number ≥ 50, `cupom` (se enviado) é string e `altaTemporada` (se enviado) é boolean. Qualquer falha → **400** com a mensagem padrão. Extras: limite de 10 kb no corpo, JSON malformado → 400 em JSON, rota inexistente → 404 em JSON, erro inesperado → 500 sem stack trace, cabeçalho `X-Powered-By` desativado. |
| #103 | Adaptativa | `import 'dotenv/config'`, `PORT = Number(process.env.PORT) \|\| 3000`, e `SIGTERM`/`SIGINT` com `server.close()`: termina as requisições em andamento antes de sair, e força a saída em 8 s (antes do SIGKILL do Docker, que vem aos 10 s). |
| #104 | Aperfeiçoadora | Campo `altaTemporada`. Se `true`, `taxaAltaTemporada = 10% do subtotal`. O desconto por dias é calculado sobre `subtotal + taxa`, depois entra o cupom. Retorno: `subtotal`, `taxaAltaTemporada`, `desconto`, `total`. |

**Interpretação do #104:** o enunciado pede a taxa "antes de aplicar eventuais descontos", então o desconto por dias incide sobre o valor **já com a taxa**. Exemplo (curl do roteiro): 5 × R$ 100 = **500** → taxa **50** → base 550 → desconto 5% = **27,50** → cupom −50 → total **472,50**.

## Fase 1 – Rodando localmente

```bash
npm install
cp .env.example .env
npm run dev
```

Em outro terminal:

```bash
curl http://localhost:3000/health

curl -X POST http://localhost:3000/api/reservas \
  -H "Content-Type: application/json" \
  -d '{"cliente":"Jo", "dias":-2, "valorDiaria":30}'

curl -X POST http://localhost:3000/api/reservas \
  -H "Content-Type: application/json" \
  -d '{"cliente":"Carlos Silva", "dias":5, "valorDiaria":100, "altaTemporada":true, "cupom":"UNIVERTIX10"}'
```

Respostas esperadas (validadas):

```json
{"status":"UP","uptime":1.97,"timestamp":"2026-11-27T01:31:17.398Z","versao":"1.0.0","ambiente":"development"}

HTTP 400 → {"erro":"Dados de reserva inválidos. Verifique os campos enviados."}

HTTP 201 → {"mensagem":"Reserva criada com sucesso!","reserva":{"id":"1","cliente":"Carlos Silva","dias":5,
  "valorDiaria":100,"altaTemporada":true,"subtotal":500,"taxaAltaTemporada":50,"desconto":27.5,"total":472.5}}
```

Ao apertar **Ctrl+C** no `npm run dev`, aparece `Recebido SIGINT. Encerrando servidor graciosamente...`.

## Fase 2 – Docker

> ⚠️ **Rode `npm install` antes do `docker build`.** Ele gera o `package-lock.json`, que o `npm ci` do Dockerfile exige.

```bash
docker build -t reservapro-api:v1 .
docker images | grep reservapro-api

docker run -d --name reservapro-container -p 8080:3000 \
  -e PORT=3000 -e NODE_ENV=production reservapro-api:v1

docker ps                          # depois de ~10 s o STATUS mostra "(healthy)"
docker logs reservapro-container
curl http://localhost:8080/health  # ← print deste comando + docker ps (entregável 3)

curl -X POST http://localhost:8080/api/reservas \
  -H "Content-Type: application/json" \
  -d '{"cliente":"Turista da Nuvem", "dias":7, "valorDiaria":120, "altaTemporada":false}'
# HTTP 201 → subtotal 840, taxaAltaTemporada 0, desconto 42, total 798

docker stop reservapro-container   # o log mostra o graceful shutdown (SIGTERM)
docker logs reservapro-container
```

Com Docker Compose:

```bash
docker rm reservapro-container
docker compose up -d --build
docker compose ps
docker compose logs
docker compose down
```

### Diferenças em relação ao Dockerfile do roteiro

- **`node:22-alpine` em vez de `node:18-alpine`:** o Node 18 chegou ao fim de suporte em abril de 2025 e não recebe mais correções de segurança.
- **`npm ci` no builder (em vez de `npm install`):** instalação reprodutível, fiel ao lockfile.
- **`npm cache clean --force` no runner:** imagem menor.
- **`HEALTHCHECK` usando a rota `/health`:** o `docker ps` mostra se o container está `healthy`.
- **`version:` removido do compose:** está obsoleto no Compose v2 e só gera aviso.
