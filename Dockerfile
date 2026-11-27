# -------------------------------------------------------------
# ESTÁGIO 1: Build da aplicação (Compilação do TypeScript)
# -------------------------------------------------------------
# node:22 (LTS ativa). O node:18 do roteiro chegou ao fim de suporte em abr/2025
# e não recebe mais correções de segurança.
FROM node:22-alpine AS builder

WORKDIR /app

# Copia manifestos de dependências (package.json + package-lock.json)
COPY package*.json tsconfig.json ./

# Instala TODAS as dependências (dev + prod), exatamente como no lockfile
RUN npm ci

# Copia o código-fonte
COPY src ./src

# Compila o TypeScript para JavaScript (gera a pasta /app/dist)
RUN npm run build

# -------------------------------------------------------------
# ESTÁGIO 2: Imagem final para Produção (Enxuta e Segura)
# -------------------------------------------------------------
FROM node:22-alpine AS runner

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000

# Copia apenas os manifestos
COPY package*.json ./

# Instala SOMENTE dependências de produção e limpa o cache do npm
RUN npm ci --omit=dev && npm cache clean --force

# Copia os artefatos compilados em JS do estágio anterior (sem .ts, sem typescript)
COPY --from=builder /app/dist ./dist

# Declara a porta que o container disponibiliza
EXPOSE 3000

# Executa com usuário não-root por segurança (boa prática de nuvem)
USER node

# Health check do próprio Docker usando a rota /health (ticket #101)
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD wget -qO- "http://localhost:${PORT}/health" || exit 1

# Comando de inicialização oficial (formato exec: o Node é o PID 1 e recebe o SIGTERM)
CMD ["node", "dist/server.js"]
