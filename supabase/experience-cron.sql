-- Run separately on the hosted project after configuring pg_cron, pg_net and
-- Vault secrets avalon_base_url and avalon_experience_cron_secret.
select cron.schedule('avalon-experience', '* * * * *', $job$
  select net.http_post(
    url := rtrim((select decrypted_secret from vault.decrypted_secrets where name='avalon_base_url'), '/')
      || '/api/internal/experience/run',
    headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer ' ||
      (select decrypted_secret from vault.decrypted_secrets where name='avalon_experience_cron_secret')),
    body := '{}'::jsonb,
    timeout_milliseconds := 15000
  ) where exists(select 1 from public.experience_learning_jobs
    where material is not null and (expires_at <= now() or (source='platform' and stage in ('reviewing','curating'))));
$job$);
