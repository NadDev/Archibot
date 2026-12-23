create extension if not exists pg_cron with schema pg_catalog;
grant usage on schema cron to postgres;
grant all privileges on all tables in schema cron to postgres;

create table if not exists public.project_chat_messages (
  id text primary key default gen_random_uuid()::text,
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  role text not null check (role in ('student', 'assistant')),
  content text not null check (length(content) between 1 and 12000),
  image_names text[] not null default '{}',
  answer jsonb,
  created_at timestamptz not null default now(),
  constraint project_chat_messages_role_answer_check
    check ((role = 'student' and answer is null) or role = 'assistant')
);

create index if not exists project_chat_messages_owner_project_created_idx
  on public.project_chat_messages (owner_id, project_id, created_at, id);
create index if not exists project_chat_messages_created_at_idx
  on public.project_chat_messages (created_at);

alter table public.project_chat_messages enable row level security;

revoke all privileges on table public.project_chat_messages from anon, authenticated;
grant select, insert on table public.project_chat_messages to authenticated;

drop policy if exists project_chat_messages_owner_select on public.project_chat_messages;
create policy project_chat_messages_owner_select on public.project_chat_messages
for select
to authenticated
using (
  owner_id = (select auth.uid())
  and exists (
    select 1
    from public.projects as project
    where project.id = project_id
      and project.owner_id = (select auth.uid())
  )
);

drop policy if exists project_chat_messages_owner_insert on public.project_chat_messages;
create policy project_chat_messages_owner_insert on public.project_chat_messages
for insert
to authenticated
with check (
  owner_id = (select auth.uid())
  and exists (
    select 1
    from public.projects as project
    where project.id = project_id
      and project.owner_id = (select auth.uid())
  )
);

do $$
declare
  existing_job record;
begin
  for existing_job in
    select jobid
    from cron.job
    where jobname = 'archiprof_purge_project_chat_messages_90d'
  loop
    perform cron.unschedule(existing_job.jobid);
  end loop;

  perform cron.schedule(
    'archiprof_purge_project_chat_messages_90d',
    '17 3 * * *',
    $job$delete from public.project_chat_messages
         where created_at < now() - interval '90 days';$job$
  );
end;
$$;
