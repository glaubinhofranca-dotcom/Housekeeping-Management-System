# CLAUDE.md — HouseKeeper Pro

## 1. O que é
Sistema web de gestão de governança hoteleira (Housekeeping Management System) em tempo real para hotéis, com suporte a 3 idiomas (EN/PT/ES), controle de acesso por papel (`admin`, `supervisor`, `housekeeper`), auditoria de alterações e indicadores operacionais do turno.

## 2. Arquitetura e Regra de Dependência
Arquitetura em camadas inspirada em Clean Architecture + DDD leve (proporcional ao tamanho do app):
- `src/domain/`: tipos, constantes, regras de domínio (`roomRules.ts`) e seletores puros (`roomSelectors.ts`). **Regra de ouro**: ZERO imports de `react`, `zustand`, `@supabase/supabase-js` ou bibliotecas de UI.
- `src/application/`: stores Zustand (`useAuthStore`, `useRoomStore`, `useAppStore`) e contexto i18n. Orquestra casos de uso, atualização otimista com rollback e notificações.
- `src/infrastructure/`: adaptadores externos (`supabase.ts`, `logger.ts`, `persistence.ts`, `nanoid.ts`).
- `src/presentation/`: páginas e componentes React/Tailwind (sem regra de negócio crítica duplicada).
- `supabase/schema.sql`: schema idempotente, RLS sem recursão, triggers de domínio/auditoria e views de BI.
- `tests/`: testes unitários de domínio e seletores (rodados via `npm test`).

## 3. Stack Fechada
- React `18.3.1` + TypeScript `5.4.5` + Vite `5.2.10`
- Tailwind CSS `3.4.3` + `lucide-react` + `react-window`
- Zustand `4.5.2` + `@supabase/supabase-js` `2.108.2`
- Testes: `node:test` + `esbuild` (sem dependências extras)
- Não adicionar bibliotecas pesadas sem justificativa arquitetural clara.

## 4. Regras que Evitam Armadilhas Conhecidas (Não Pule)
1. **RLS sem recursão infinita (`42P17`) e sem funções expostas**: policies em `public.profiles` NUNCA podem fazer `SELECT` direto na própria tabela `public.profiles`. Use sempre as funções no schema não exposto `private` com `SET search_path = ''` encapsuladas em `(SELECT ...)`: `(SELECT private.current_user_role())`, `(SELECT private.is_admin())` e `(SELECT private.is_admin_or_supervisor())`.
2. **Proteção contra escalonamento de privilégio (`user_metadata`)**: nunca confie em `user_metadata.role` para autorização no cliente ou no banco. A policy `UPDATE` em `public.profiles` deve manter `WITH CHECK ((SELECT private.is_admin()) OR ((SELECT auth.uid()) = id AND role = (SELECT private.current_user_role())))`.
3. **Views com `security_invoker = true`**: toda view em `public` (`v_shift_kpis`, `v_housekeeper_workload`, `v_room_turnaround_history`) deve usar `WITH (security_invoker = true)` para respeitar RLS.
4. **Rotas protegidas e `first-run`**: rotas `/login`, `/dashboard`, `/my-rooms` e `/admin` são protegidas por `resolveRouteAccess()` + `<ProtectedRoute />` e suportadas em refresh pelo `vercel.json`. O primeiro acesso é checado via RPC `public.has_any_profile()` (nunca por `SELECT count(*)` anônimo sob RLS).
5. **Integridade de FK UUID**: `rooms.assigned_to` referencia `public.profiles(id)` (UUID). Nunca coloque strings fictícias (`'hk-1'`) em `DEFAULT_ROOMS` — use `null`.
6. **Ciclo de sessão pós-login**: `useAuthStore.init()` verifica o usuário no servidor com `getUser()` e escuta `onAuthStateChange`; `useRoomStore.init()` dispara reativamente quando `profile?.id` muda em `src/App.tsx` e `reset()` limpa canais Realtime no logout.
7. **Fonte única de status pendentes**: importe `HOUSEKEEPER_WORK_STATUSES` e `DND_ELIGIBLE_STATUSES` de `src/domain/roomRules.ts`. Nunca inclua `'clean'` como status pendente da camareira.
8. **Segurança em exportação CSV**: toda célula exportada deve passar por `sanitizeCsvCell()` para neutralizar CSV/Excel Formula Injection (`=`, `+`, `-`, `@`).
9. **Sem segredos no código ou nos logs**: nunca exponha `service_role_key` no front-end e nunca logue senhas ou tokens (`logger.ts` redige campos sensíveis automaticamente).

## 5. Contratos
- **Tabelas Supabase**: `public.profiles`, `public.rooms`, `public.room_history`.
- **Views de BI (Power BI / Excel / SQL)**:
  - `public.v_shift_kpis` — resumo de conclusão do turno.
  - `public.v_housekeeper_workload` — carga e taxa de conclusão por camareira.
  - `public.v_room_turnaround_history` — histórico auditável com nomes dos responsáveis.
- **Variáveis de ambiente**: `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` (ver `.env.example`).

## 6. Personas e Cenários (UX)
- **Supervisora (Anne / Raquel)**: inicia o turno, carrega/ajusta quartos, distribui para camareiras, acompanha gargalos no painel `KPIs / CSV`, inspeciona quartos `clean` → `inspected` e exporta o fechamento do turno.
- **Camareira (Marcia / Rodrigo)**: acessa no celular, vê sua fila ordenada por prioridade, marca quartos como `Pronto p/ Inspeção` (`clean`) ou `Não Perturbe` (`dnd` apenas se `occupied_dirty`).
- **Administrador (Glauber / Mackenzie)**: gerencia contas, cargos e auditoria.

## 7. Glossário de Domínio (DDD) & Invariantes
- **Quarto Pendente**: quarto em `checkout`, `checkin_pending`, `occupied_dirty` ou `vacant_dirty`.
- **Pronto p/ Inspeção (`clean`)**: limpo pela camareira, aguardando validação da supervisora (`inspected`).
- **Invariantes**:
  - Senha exige mínimo de 8 caracteres com letras e números.
  - Número de quarto não pode ser vazio nem duplicado.
  - Camareira só altera quartos atribuídos a ela e só transita pendente → `clean` (ou `occupied_dirty` → `dnd`).
  - Toda falha de persistência no Supabase reverte o estado otimista e exibe toast ao usuário.

## 8. Ciclo Operacional PDCA (Governança)
- **Plan**: carregar quartos do dia (`Load Rooms`) e balancear carga entre camareiras.
- **Do**: equipe executa limpeza seguindo ordem de prioridade (checkout → check-in pendente → ocupado sujo → vago sujo).
- **Check**: supervisora monitora `KPIs / CSV`, histórico de auditoria (`room_history`) e views SQL no Power BI/Excel.
- **Act**: realocar quartos sem responsável (`unassignedPendingRooms`) e ajustar gargalos por andar no turno seguinte.

## 9. Comandos
- `npm run dev` — servidor de desenvolvimento Vite
- `npm run type-check` — verificação TypeScript estrita (`tsc --noEmit`)
- `npm test` — suíte de testes unitários de domínio e seletores
- `npm run build` — build de produção (`tsc && vite build`)

## 10. Decisões (ADR Curto)
- **2026-08**: Adotado Supabase Auth + RLS + Realtime para sincronização instantânea entre supervisão e camareiras sem backend customizado.
- **2026-12**: Extraídas regras de negócio e seletores para `src/domain/` puro + testes automatizados com `node:test`/`esbuild` (zero novas dependências) + triggers de domínio no PostgreSQL para defesa em profundidade.
