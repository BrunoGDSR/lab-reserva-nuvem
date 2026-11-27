# ARQUITETURA.md – ReservaPro: Manutenção, Nuvem e Arquitetura

**Disciplina:** Engenharia de Software II – Módulo 05
**Integrantes:** _(preencher)_ – Engenheiro de Software / Arquiteto Cloud

---

## 1. Diagnóstico dos 4 tipos de manutenção

| Ticket | Tipo | Por quê |
|---|---|---|
| **#101 – Health Check** | **Preventiva** | Nada estava quebrado. A rota `/health` foi criada para **antecipar** falhas: permite que o load balancer e o orquestrador detectem um container doente e o reiniciem ou tirem do tráfego antes que o usuário perceba. |
| **#102 – Validação/OWASP** | **Corretiva** | Corrige um **defeito existente**. A API aceitava dados inválidos (`dias: -2`, `cliente: 123`, `dias: "5"`) e gravava `NaN` e lixo no banco. A validação estrita, sem coerção, elimina o bug e a vulnerabilidade (Injection / Data Integrity Failures). |
| **#103 – PORT / dotenv / SIGTERM** | **Adaptativa** | O software funcionava, mas o **ambiente mudou** (local → nuvem). Ele foi adaptado ao novo ambiente: porta vinda de `process.env.PORT` (12-Factor, fator III – Config) e encerramento gracioso quando o orquestrador envia `SIGTERM`. |
| **#104 – Alta temporada** | **Aperfeiçoadora (Perfectiva)** | Atende a um **novo requisito de negócio** do PO: taxa de 10% em alta temporada e detalhamento do cálculo. Não corrige nada, evolui a funcionalidade. |

**Maior impacto na prevenção de débito técnico futuro: a Preventiva (#101).** Ela é a única feita **antes** de um problema existir, e foi isso que mudou a forma de operar o sistema. Com observabilidade (health check, uptime, versão e ambiente), as falhas são detectadas e tratadas automaticamente, em vez de virar incidente e "conserto às pressas". Esse tipo de conserto é justamente o que gera débito técnico (gambiarras sob pressão).

O #102 também pesa bastante: ao centralizar a validação num middleware tipado, ele cria um **padrão reutilizável** e evita que cada rota nova repita, ou esqueça, as mesmas checagens. Mas é uma correção reativa, enquanto a preventiva atua na causa: a falta de visibilidade sobre o sistema.

---

## 2. Monolito vs. Microsserviços: o ponto de virada

### a) Os 2 maiores gargalos de manter o monolito

1. **Escalabilidade desigual e cara.** O pico vai de ~500 req/dia para **300.000 req/hora** (~83 req/s), e quase todo esse aumento vem de consultas ao catálogo e de reservas. No monolito, a única saída é **replicar a aplicação inteira**, incluindo pagamentos, notificações e reviews, que não precisam escalar na mesma proporção. O custo de infraestrutura sobe muito. Além disso, a confirmação PIX **bloqueia o servidor web central**: uma chamada lenta ao banco segura as conexões e derruba a disponibilidade de **todas** as funcionalidades. Um único ponto de falha afeta tudo (o *blast radius* é o sistema inteiro).
2. **Conflitos de deploy entre os 4 squads.** Todos mexem na mesma base de código e publicam um **único artefato**. Uma mudança no layout do e-mail (Notificações) obriga a redeployar Pagamentos, e um bug em Reviews pode derrubar o checkout. Isso gera fila de merge, *release train* lento, conflitos de código, regressões cruzadas e medo de fazer deploy, principalmente perto da Black Friday, quando todo mundo quer publicar. Pela **Lei de Conway**, quatro times independentes acabam brigando dentro de uma arquitetura que só permite um ciclo de entrega.

### b) Qual serviço extrair primeiro: **Pagamentos & PIX**

- É a **dor mais concreta** do cenário: a integração com as APIs bancárias é lenta e trava o servidor central. Isolar esse serviço **contém a falha**: se o banco demorar, só o serviço de pagamentos sofre, e o catálogo e as reservas continuam no ar.
- Permite uma **comunicação assíncrona**: a reserva fica "aguardando pagamento", e a confirmação PIX chega por fila/eventos ou webhook. Assim nenhuma thread do servidor web fica esperando o banco. Também dá para aplicar *timeouts*, *retries* e *circuit breaker* só nesse ponto.
- Tem **fronteira de domínio clara** (*bounded context*) e um squad dono dele. Também tem requisitos próprios de **segurança e compliance** (dados financeiros, PCI/LGPD), que ficam mais fáceis de auditar num serviço isolado, com acesso restrito.
- Segue o padrão **Strangler Fig**: extrai-se um serviço por vez, começando pelo de maior retorno. Logo depois, **Notificações** é uma boa candidata, por ser naturalmente assíncrona e pouco acoplada.

*(Um argumento alternativo válido seria extrair primeiro o **Catálogo**, porque ele recebe o maior volume de leitura. Mas esse problema já se resolve em boa parte com cache/CDN e réplicas do monolito, enquanto o travamento do PIX só se resolve com isolamento.)*

### c) O "custo oculto" dos microsserviços

- **Consistência de dados distribuída:** cada serviço tem seu próprio banco, e acabam as transações ACID entre "reserva" e "pagamento". É preciso lidar com **consistência eventual**, o **padrão Saga** (com ações de compensação, como "cancelar reserva se o PIX expirar"), idempotência (o mesmo webhook PIX pode chegar duas vezes) e *outbox pattern*. Erros aqui causam reservas pagas e não confirmadas, ou o contrário.
- **Complexidade de rede e operação:** o que antes era uma chamada de função vira chamada pela rede, que pode falhar, ficar lenta ou repetir. Passa a ser necessário ter service discovery, API Gateway, timeouts, retries, circuit breakers e versionamento de contratos entre squads.
- **Monitoramento muito mais difícil:** um erro pode atravessar 4 serviços. Sem **logs centralizados, métricas e tracing distribuído** (OpenTelemetry, correlation-id), achar a causa vira uma investigação. Cada serviço também precisa do seu próprio `/health`, CI/CD, Dockerfile e alertas.
- **Custo humano e financeiro:** mais infraestrutura (orquestrador, filas, vários bancos), maturidade em DevOps/SRE e testes de contrato. Para um sistema que até pouco tempo atrás tinha 500 req/dia, é fácil cair num **"monolito distribuído"**, com todos os custos dos microsserviços e nenhum dos benefícios.

**Conclusão:** a recomendação é uma migração **incremental**. Primeiro, modularizar o monolito (monolito modular, com fronteiras por squad). Depois, extrair só o que justifica o custo, começando por Pagamentos/PIX.

---

## 3. Docker e segurança na nuvem

### a) Por que Multi-Stage Build em vez de `npm run dev`/`ts-node` numa imagem só?

- **Desempenho:** o `ts-node`/`ts-node-dev` compila o TypeScript **em tempo de execução**. Isso consome mais memória e CPU e deixa o boot lento, o que é ruim quando o orquestrador sobe réplicas às pressas num pico como a Black Friday. Em produção deve rodar **JavaScript já compilado** (`node dist/server.js`).
- **Tamanho:** a imagem final não carrega `typescript`, `ts-node-dev`, `@types/*`, os fontes `.ts` nem o cache do npm. Ela fica bem menor, e isso significa pull e deploy mais rápidos e menos armazenamento no registry.
- **Superfície de ataque:** cada pacote a mais é uma possível vulnerabilidade (CVE). Compiladores e ferramentas de desenvolvimento não têm função em produção, e deixá-los lá só aumenta o risco. O `npm run dev` ainda usa `--respawn` (*watch* de arquivos), um recurso de desenvolvimento que não faz sentido num container imutável.
- **Reprodutibilidade:** o estágio *builder* compila sempre no mesmo ambiente (Node 22 Alpine + `npm ci` com lockfile). Isso elimina o problema do "na minha máquina funciona".

### b) Por que `USER node`? E se fosse omitido?

Por padrão, o processo dentro do container roda como **root (UID 0)**. A instrução `USER node` faz a aplicação rodar com o usuário sem privilégios que a imagem oficial do Node já traz, aplicando o **princípio do menor privilégio**.

Sem essa linha, se um atacante explorar uma falha na aplicação ou numa dependência (RCE, *path traversal*, pacote npm malicioso), ele ganha **root dentro do container**. Com isso ele consegue:

- alterar arquivos da aplicação e instalar ferramentas (`apk add`);
- ler segredos e variáveis de ambiente;
- usar o container como ponto de partida para atacar outros serviços da rede;
- tentar **escapar do container** para o host, explorando falhas do kernel ou do runtime, volumes montados, o socket do Docker ou *capabilities* extras. Como root dentro do container costuma ser o mesmo UID 0 do host (sem *user namespaces*), uma fuga dessas pode dar controle da máquina inteira.

Além disso, muitos ambientes de nuvem e políticas de Kubernetes (`runAsNonRoot`, Pod Security Standards) **bloqueiam** containers que rodam como root. Rodar como usuário comum é uma camada de defesa em profundidade que custa uma linha.
