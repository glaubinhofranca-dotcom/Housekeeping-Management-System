-- ============================================================================
-- HOUSEKEEPER PRO — SCHEMA, AUTH/RLS OFICIAL SUPABASE, TRIGGERS E VIEWS DE BI
-- Idempotente: pode ser re-executado com segurança no SQL Editor do Supabase.
-- Segue o checklist oficial de segurança e performance do Supabase Postgres:
--   • Funções SECURITY DEFINER no schema não exposto `private` com search_path = ''
--   • Chamadas (SELECT auth.uid()) encapsuladas nas policies (initPlan caching)
--   • Views analíticas com security_invoker = true (nunca ignoram RLS)
--   • Trigger de signup imune a spoofing de role via user_metadata
-- ============================================================================

-- 0. Schema privado (não exposto na Data API do PostgREST)
CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon;
GRANT USAGE ON SCHEMA private TO authenticated;

-- 1. Tabela de Perfis
CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'housekeeper' CHECK (role IN ('admin', 'supervisor', 'housekeeper')),
  email TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 2. Tabela de Quartos
CREATE TABLE IF NOT EXISTS public.rooms (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL,
  floor INT NOT NULL,
  type TEXT NOT NULL,
  status TEXT NOT NULL,
  priority INT NOT NULL,
  assigned_to UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  notes TEXT DEFAULT '',
  guest_name TEXT,
  checkin_time TEXT,
  beds INT DEFAULT 1,
  last_updated TIMESTAMPTZ DEFAULT NOW()
);

-- 3. Tabela de Histórico e Auditoria de Quartos (Audit Trail)
CREATE TABLE IF NOT EXISTS public.room_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id TEXT NOT NULL,
  changed_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  old_status TEXT,
  new_status TEXT,
  old_assigned_to UUID,
  new_assigned_to UUID,
  notes TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- INTEGRIDADE RELACIONAL, RESTRIÇÕES E ÍNDICES (NEC CT5610 / Postgres Best Practices)
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'rooms_status_check') THEN
    ALTER TABLE public.rooms ADD CONSTRAINT rooms_status_check CHECK (
      status IN (
        'vacant_dirty', 'checkout', 'checkin_pending', 'occupied_dirty',
        'clean', 'inspected', 'dnd', 'out_of_order'
      )
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'rooms_type_check') THEN
    ALTER TABLE public.rooms ADD CONSTRAINT rooms_type_check CHECK (
      type IN ('standard', 'deluxe', 'suite', 'presidential')
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'rooms_floor_check') THEN
    ALTER TABLE public.rooms ADD CONSTRAINT rooms_floor_check CHECK (floor BETWEEN 1 AND 99);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'rooms_beds_check') THEN
    ALTER TABLE public.rooms ADD CONSTRAINT rooms_beds_check CHECK (beds BETWEEN 1 AND 10);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'rooms_priority_check') THEN
    ALTER TABLE public.rooms ADD CONSTRAINT rooms_priority_check CHECK (priority >= 0);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_rooms_status ON public.rooms (status);
CREATE INDEX IF NOT EXISTS idx_rooms_assigned_to ON public.rooms (assigned_to);
CREATE INDEX IF NOT EXISTS idx_rooms_floor_priority ON public.rooms (floor, priority);
CREATE INDEX IF NOT EXISTS idx_room_history_room_created ON public.room_history (room_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_profiles_role ON public.profiles (role);

-- ----------------------------------------------------------------------------
-- FUNÇÕES INTERNAS DE AUTORIZAÇÃO (SCHEMA PRIVATE + search_path = '')
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.current_user_role()
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = ''
AS $$
DECLARE
  v_role TEXT;
BEGIN
  SELECT p.role INTO v_role
  FROM public.profiles AS p
  WHERE p.id = (SELECT auth.uid());
  RETURN v_role;
END;
$$;

CREATE OR REPLACE FUNCTION private.is_admin()
RETURNS BOOLEAN
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = ''
AS $$
  SELECT private.current_user_role() = 'admin';
$$;

CREATE OR REPLACE FUNCTION private.is_admin_or_supervisor()
RETURNS BOOLEAN
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = ''
AS $$
  SELECT private.current_user_role() IN ('admin', 'supervisor');
$$;

REVOKE ALL ON FUNCTION private.current_user_role() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION private.is_admin() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION private.is_admin_or_supervisor() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.current_user_role() TO authenticated;
GRANT EXECUTE ON FUNCTION private.is_admin() TO authenticated;
GRANT EXECUTE ON FUNCTION private.is_admin_or_supervisor() TO authenticated;

-- RPC booleana segura para tela de login detectar primeiro acesso sem expor dados de profiles
CREATE OR REPLACE FUNCTION public.has_any_profile()
RETURNS BOOLEAN
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM public.profiles LIMIT 1);
$$;

REVOKE ALL ON FUNCTION public.has_any_profile() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.has_any_profile() TO anon, authenticated;

-- ----------------------------------------------------------------------------
-- ROW LEVEL SECURITY (RLS) — OTIMIZADO COM (SELECT ...)
-- ----------------------------------------------------------------------------
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rooms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.room_history ENABLE ROW LEVEL SECURITY;

-- Menor privilégio na camada de grants: anon não acessa tabelas diretamente
REVOKE ALL ON public.profiles FROM anon;
REVOKE ALL ON public.rooms FROM anon;
REVOKE ALL ON public.room_history FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.profiles TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.rooms TO authenticated;
GRANT SELECT ON public.room_history TO authenticated;

-- Políticas de PROFILES (sem recursão e sem escalonamento de privilégio)
DROP POLICY IF EXISTS "Usuários autenticados podem ver perfis" ON public.profiles;
DROP POLICY IF EXISTS "Usuários podem atualizar o próprio nome" ON public.profiles;
DROP POLICY IF EXISTS "Admins possuem controle total de perfis" ON public.profiles;
DROP POLICY IF EXISTS "Allow all ops on profiles" ON public.profiles;
DROP POLICY IF EXISTS "Leitura de perfis para autenticados" ON public.profiles;
DROP POLICY IF EXISTS "Inserção de perfis" ON public.profiles;
DROP POLICY IF EXISTS "Atualização de perfis" ON public.profiles;
DROP POLICY IF EXISTS "Exclusão de perfis por admin" ON public.profiles;

CREATE POLICY "Leitura de perfis para autenticados"
  ON public.profiles FOR SELECT
  TO authenticated
  USING (true);

CREATE POLICY "Inserção de perfis"
  ON public.profiles FOR INSERT
  TO authenticated
  WITH CHECK (
    (SELECT private.is_admin())
    OR (
      (SELECT auth.uid()) = id
      AND (role = 'housekeeper' OR NOT (SELECT public.has_any_profile()))
    )
  );

CREATE POLICY "Atualização de perfis"
  ON public.profiles FOR UPDATE
  TO authenticated
  USING ((SELECT auth.uid()) = id OR (SELECT private.is_admin()))
  WITH CHECK (
    (SELECT private.is_admin())
    OR ((SELECT auth.uid()) = id AND role = (SELECT private.current_user_role()))
  );

CREATE POLICY "Exclusão de perfis por admin"
  ON public.profiles FOR DELETE
  TO authenticated
  USING ((SELECT private.is_admin()));

-- Políticas de ROOMS (menor privilégio: camareira só atualiza quartos atribuídos a ela)
DROP POLICY IF EXISTS "Usuários autenticados podem ler quartos" ON public.rooms;
DROP POLICY IF EXISTS "Camareiras podem atualizar status dos quartos" ON public.rooms;
DROP POLICY IF EXISTS "Apenas admins/supervisores podem deletar/criar quartos" ON public.rooms;
DROP POLICY IF EXISTS "Allow all ops on rooms" ON public.rooms;
DROP POLICY IF EXISTS "Leitura de quartos para autenticados" ON public.rooms;
DROP POLICY IF EXISTS "Atualização de quartos para autenticados" ON public.rooms;
DROP POLICY IF EXISTS "Escrita e exclusão de quartos por admin/supervisor" ON public.rooms;
DROP POLICY IF EXISTS "Camareiras atualizam apenas quartos atribuídos" ON public.rooms;
DROP POLICY IF EXISTS "Inserção de quartos por admin/supervisor" ON public.rooms;
DROP POLICY IF EXISTS "Exclusão de quartos por admin/supervisor" ON public.rooms;

CREATE POLICY "Leitura de quartos para autenticados"
  ON public.rooms FOR SELECT
  TO authenticated
  USING (true);

CREATE POLICY "Inserção de quartos por admin/supervisor"
  ON public.rooms FOR INSERT
  TO authenticated
  WITH CHECK ((SELECT private.is_admin_or_supervisor()));

CREATE POLICY "Camareiras atualizam apenas quartos atribuídos"
  ON public.rooms FOR UPDATE
  TO authenticated
  USING ((SELECT private.is_admin_or_supervisor()) OR assigned_to = (SELECT auth.uid()))
  WITH CHECK ((SELECT private.is_admin_or_supervisor()) OR assigned_to = (SELECT auth.uid()));

CREATE POLICY "Exclusão de quartos por admin/supervisor"
  ON public.rooms FOR DELETE
  TO authenticated
  USING ((SELECT private.is_admin_or_supervisor()));

-- Políticas de ROOM_HISTORY (somente leitura para autenticados; gravação via trigger)
DROP POLICY IF EXISTS "Usuários autenticados podem ver histórico" ON public.room_history;
CREATE POLICY "Usuários autenticados podem ver histórico"
  ON public.room_history FOR SELECT
  TO authenticated
  USING (true);

-- Limpar versões antigas expostas em public.* se existirem
DROP FUNCTION IF EXISTS public.is_admin();
DROP FUNCTION IF EXISTS public.is_admin_or_supervisor();
DROP FUNCTION IF EXISTS public.current_user_role();

-- ----------------------------------------------------------------------------
-- REALTIME (VERIFICAÇÃO IDEMPOTENTE)
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'rooms'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.rooms;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'profiles'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.profiles;
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- TRIGGERS DE DOMÍNIO E AUDITORIA (search_path = '')
-- ----------------------------------------------------------------------------

-- Trigger 1: Sincronizar novos usuários do Supabase Auth com public.profiles
-- Imune a escalonamento via raw_user_meta_data: só permite 'admin' no bootstrap inicial (tabela vazia).
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_has_profiles BOOLEAN;
  v_role TEXT;
BEGIN
  SELECT EXISTS (SELECT 1 FROM public.profiles LIMIT 1) INTO v_has_profiles;
  IF NOT v_has_profiles THEN
    v_role := 'admin';
  ELSE
    v_role := 'housekeeper';
  END IF;

  INSERT INTO public.profiles (id, name, role, email)
  VALUES (
    NEW.id,
    COALESCE(NULLIF(TRIM(NEW.raw_user_meta_data->>'name'), ''), split_part(NEW.email, '@', 1)),
    v_role,
    LOWER(NEW.email)
  )
  ON CONFLICT (id) DO NOTHING;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- Trigger 2: Defesa em profundidade — camareira só altera status/priority/notes e transições válidas
CREATE OR REPLACE FUNCTION public.enforce_housekeeper_room_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_role TEXT;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RETURN NEW;
  END IF;

  v_role := private.current_user_role();
  IF v_role IN ('admin', 'supervisor') THEN
    RETURN NEW;
  END IF;

  IF NEW.number IS DISTINCT FROM OLD.number
     OR NEW.floor IS DISTINCT FROM OLD.floor
     OR NEW.type IS DISTINCT FROM OLD.type
     OR NEW.beds IS DISTINCT FROM OLD.beds
     OR NEW.assigned_to IS DISTINCT FROM OLD.assigned_to
     OR NEW.guest_name IS DISTINCT FROM OLD.guest_name
     OR NEW.checkin_time IS DISTINCT FROM OLD.checkin_time THEN
    RAISE EXCEPTION 'Housekeepers cannot modify administrative room attributes.';
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF OLD.status NOT IN ('checkout', 'checkin_pending', 'occupied_dirty', 'vacant_dirty') THEN
      RAISE EXCEPTION 'Only supervisors or admins can change a completed or locked room.';
    END IF;
    IF NOT (
      NEW.status = 'clean'
      OR (NEW.status = 'dnd' AND OLD.status = 'occupied_dirty')
    ) THEN
      RAISE EXCEPTION 'Invalid status transition for housekeeper role.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS before_room_update_guard ON public.rooms;
CREATE TRIGGER before_room_update_guard
  BEFORE UPDATE ON public.rooms
  FOR EACH ROW EXECUTE FUNCTION public.enforce_housekeeper_room_update();

-- Trigger 3: Auditoria automática de alterações nos quartos
CREATE OR REPLACE FUNCTION public.log_room_changes()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF (OLD.status IS DISTINCT FROM NEW.status) OR (OLD.assigned_to IS DISTINCT FROM NEW.assigned_to) THEN
    INSERT INTO public.room_history (
      room_id,
      changed_by,
      old_status,
      new_status,
      old_assigned_to,
      new_assigned_to,
      notes
    ) VALUES (
      NEW.id,
      (SELECT auth.uid()),
      OLD.status,
      NEW.status,
      OLD.assigned_to,
      NEW.assigned_to,
      NEW.notes
    );
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_room_updated ON public.rooms;
CREATE TRIGGER on_room_updated
  AFTER UPDATE ON public.rooms
  FOR EACH ROW EXECUTE FUNCTION public.log_room_changes();

-- ----------------------------------------------------------------------------
-- VIEWS ANALÍTICAS COM security_invoker = true (RESPEITAM RLS!)
-- ----------------------------------------------------------------------------

CREATE OR REPLACE VIEW public.v_shift_kpis
WITH (security_invoker = true) AS
SELECT
  COUNT(*) AS total_rooms,
  COUNT(*) FILTER (WHERE status IN ('checkout', 'checkin_pending', 'occupied_dirty', 'vacant_dirty')) AS pending_rooms,
  COUNT(*) FILTER (WHERE status = 'clean') AS clean_rooms,
  COUNT(*) FILTER (WHERE status = 'inspected') AS inspected_rooms,
  COUNT(*) FILTER (WHERE status = 'dnd') AS dnd_rooms,
  COUNT(*) FILTER (WHERE status = 'out_of_order') AS out_of_order_rooms,
  COUNT(*) FILTER (
    WHERE assigned_to IS NULL
      AND status IN ('checkout', 'checkin_pending', 'occupied_dirty', 'vacant_dirty')
  ) AS unassigned_pending_rooms,
  ROUND(
    100.0 * COUNT(*) FILTER (WHERE status IN ('clean', 'inspected'))
    / NULLIF(COUNT(*) FILTER (WHERE status NOT IN ('out_of_order', 'dnd')), 0),
    1
  ) AS completion_rate_pct
FROM public.rooms;

CREATE OR REPLACE VIEW public.v_housekeeper_workload
WITH (security_invoker = true) AS
SELECT
  p.id AS staff_id,
  p.name AS housekeeper_name,
  COUNT(r.id) AS total_assigned,
  COUNT(r.id) FILTER (WHERE r.status IN ('checkout', 'checkin_pending', 'occupied_dirty', 'vacant_dirty')) AS pending_rooms,
  COUNT(r.id) FILTER (WHERE r.status IN ('clean', 'inspected')) AS completed_rooms,
  ROUND(
    100.0 * COUNT(r.id) FILTER (WHERE r.status IN ('clean', 'inspected'))
    / NULLIF(COUNT(r.id), 0),
    1
  ) AS completion_rate_pct
FROM public.profiles p
LEFT JOIN public.rooms r ON r.assigned_to = p.id
WHERE p.role = 'housekeeper'
GROUP BY p.id, p.name
ORDER BY pending_rooms DESC, p.name ASC;

CREATE OR REPLACE VIEW public.v_room_turnaround_history
WITH (security_invoker = true) AS
SELECT
  h.id,
  h.created_at,
  h.room_id,
  r.number AS room_number,
  r.floor,
  h.old_status,
  h.new_status,
  actor.name AS changed_by_name,
  actor.role AS changed_by_role,
  prev_hk.name AS old_assignee_name,
  next_hk.name AS new_assignee_name,
  h.notes
FROM public.room_history h
LEFT JOIN public.rooms r ON r.id = h.room_id
LEFT JOIN public.profiles actor ON actor.id = h.changed_by
LEFT JOIN public.profiles prev_hk ON prev_hk.id = h.old_assigned_to
LEFT JOIN public.profiles next_hk ON next_hk.id = h.new_assigned_to
ORDER BY h.created_at DESC;

REVOKE ALL ON public.v_shift_kpis FROM anon;
REVOKE ALL ON public.v_housekeeper_workload FROM anon;
REVOKE ALL ON public.v_room_turnaround_history FROM anon;
GRANT SELECT ON public.v_shift_kpis TO authenticated;
GRANT SELECT ON public.v_housekeeper_workload TO authenticated;
GRANT SELECT ON public.v_room_turnaround_history TO authenticated;
