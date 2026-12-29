![Subagentes com avatares de personagens, modelos e esforço de raciocínio por função, além de gestão visual de tarefas e mural de discussão.](preview.svg)

> 📺 Vídeo de demonstração: [Whale Pod · uma demonstração descontraída](https://www.bilibili.com/video/BV1qkCRz5E4Z) no Bilibili — narração em chinês, por @纽扣戒指.

### 1. Duas formas de iniciar

- **Comando `/swarm` sob demanda**: envie `/swarm <tarefa>` no chat (use `/swarm start <tarefa>` se o texto começar com uma palavra de subcomando como `board`, `status` ou `stop`; anexe arquivos ou imagens diretamente na mesma mensagem) ou inicie pelo painel vazio **Whale Pod** da barra lateral direita. Se a tarefa corresponder a uma predefinição ativa (com `autoAssign` ligado), o Whale Pod apenas publica a lista de candidatos no mural (`mode = 'propose'`) e não cria nem inicia nenhum worker; o coordenador deve usar `swarm_assign` neste turno para alocar pelo menos um worker, mesmo em uma pergunta simples ou tarefa pequena. Sem correspondência ou com `autoAssign: false`, o coordenador divide o objetivo e monta a equipe, e deve chamar `swarm_assign` imediatamente.
- **Chave permanente no seletor de modelos**: abra o **seletor de modelos** abaixo da caixa de entrada e ative **Enable Whale Pod cooperation**. Enquanto estiver ligada, cada mensagem direta — perguntas e respostas curtas como “continue” incluídas — entra no fluxo Whale Pod (equivalente a `/swarm`): ao corresponder a uma predefinição, apenas a lista de candidatos é publicada e o coordenador deve usar `swarm_assign` neste turno para alocar pelo menos um worker, sem responder nem fazer o trabalho por conta própria, mesmo em uma pergunta simples ou tarefa pequena; sem correspondência ou com `autoAssign: false`, um mural vazio é aberto e a roundNote exige `swarm_assign` imediatamente. Um mural ativo é reutilizado, sem abrir nova rodada. Desativar afeta apenas mensagens posteriores e não interrompe uma rodada em curso.

### 2. Papéis distintos e ciclo de verificação

1. **Coordenador** (`@coordinator`): conduz a divisão geral e o encerramento. Define limites claros de responsabilidade e caminhos de arquivos sem sobreposição para cada executor, realizando a checagem integrada e o resumo final após todas as entregas serem aprovadas.
2. **Executores** (`@frontend`, `@backend`, `@debugger`, `@tester`, `@docs`, etc.): trabalham em paralelo em contextos isolados e publicam **relatórios** numerados no mural compartilhado (relatórios próximos no tempo são agrupados brevemente antes de acionar o coordenador).
3. **Verificadores independentes** (`@verifier-*`): conferem cada relatório segundo os critérios de aceite e registram **aprovado** (`pass`) ou **ajustes solicitados** (`changes`); a rodada só termina quando todas as tarefas ativas passam pela verificação.

### 3. Predefinições de tarefas, modelos e esforço de raciocínio

Em **Configurações → Whale Pod**, personalize o fluxo multiagente para cada cenário:

- **Predefinições prontas e personalizadas**: escolha entre seis modelos de equipe integrados — **Lean delivery** (dev + testes), **Full-stack team** (frontend + backend + testes + revisão), **Frontend experience**, **Quality delivery** (com revisão de segurança), **Docs and research** e **Maintenance** (depuração + refatoração + regressão) — ou crie regras próprias combinando 10 funções especializadas por tipo de tarefa e palavras-chave.
- **Modelo e esforço de raciocínio por função**: defina um modelo compartilhado para a equipe ou **atribua provedor, modelo e esforço de raciocínio específicos a cada papel** — por exemplo, um modelo de raciocínio profundo com esforço alto para depuração de causa-raiz ou revisão de código, e um modelo leve e veloz para edições simples ou documentação. Campos em branco herdam automaticamente o modelo da sessão ou o padrão de subagentes.
- **Limites de escala e segurança**: configure o **máximo de executores por rodada**, o intervalo de verificação silenciosa e a **lista de bloqueio de modelos**.

### 4. Gestão visual de tarefas e mural de discussão

Abra a aba **Whale Pod** na barra lateral direita da sessão para acompanhar e intervir por meio de quatro visões:

- **Overview**: exibe o objetivo da rodada, o progresso geral, a próxima ação pendente e a cadeia **Tarefa · Relatório · Revisão** de cada membro, com cópia rápida de resumo e exportação de comprovante (além da árvore de tarefas quando o plugin **Linha do tempo** está ativo).
- **Board**: todas as atribuições, relatórios e revisões ficam registrados publicamente por `#número`, com filtro por membro ou palavra-chave. O campo inferior oferece dois modos:
  - **Public post**: publica no mural e aciona destinatários com `@membro` (ou `@grupo`, `@workers`, `@verifiers`, `@all`);
  - **Direct message**: envia orientações privadas a um membro já iniciado sem publicar no mural aberto.
- **Members**: mostra o avatar de personagem, status ao vivo, modelo e esforço de raciocínio de cada função; permite retomar com um clique membros pausados por cota ou rede, revisar instruções ou removê-los.
- **Graph**: apresenta nós e conexões de delegação, menções e relações de verificação, com reprodução histórica passo a passo e tela cheia.

### 5. Referência de comandos e pré-requisitos

| Comando | Descrição |
| --- | --- |
| `/swarm <tarefa>` / `/swarm start <tarefa>` | Iniciar uma nova rodada de colaboração Whale Pod |
| `/swarm board [aPartirDe] [@membro]` | Ver mensagens do mural no chat (a partir de `#nº` ou filtradas por `@membro`) |
| `/swarm status` | Consultar o status dos membros e o avanço da verificação |
| `/swarm post @membro <mensagem>` | Publicar no mural e acionar o membro ou grupo mencionado |
| `/swarm tell @membro <mensagem>` | Enviar mensagem privada a um membro já iniciado |
| `/swarm revise @membro <novaTarefa>` | Atualizar a tarefa de um membro e exigir nova verificação |
| `/swarm model @membro <provedor> <modelo>` | Trocar o modelo de um membro em espera ou pausado |
| `/swarm remove @membro` / `/swarm stop` | Remover um membro ou encerrar a rodada atual (o mural permanece somente leitura) |
| `/swarm help` | Exibir a ajuda completa de comandos |

**Pré-requisitos:**
- **Repositório Git para tarefas que alteram arquivos**: edições paralelas usam árvores de trabalho do Git para isolar os arquivos atribuídos a cada função; perguntas, pesquisas e análises somente leitura funcionam sem Git.
- **Autorização para modelos explícitos**: herdar o modelo padrão funciona imediatamente. Ao definir modelos explícitos para funções específicas, autorize-os antes em **Plugins → Subagentes**.
