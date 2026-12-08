-- Run once in the target database after setting the Edge and Vault secrets.
begin;
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

do $$
begin
    if not exists (select 1 from vault.decrypted_secrets
        where name = 'platform_cleanup_project_url' and decrypted_secret <> '')
        or not exists (select 1 from vault.decrypted_secrets
        where name = 'platform_cleanup_job_key' and decrypted_secret ~ '^[a-f0-9]{64}$')
    then
        raise exception 'Configure the platform_cleanup_project_url and platform_cleanup_job_key Vault secrets first';
    end if;
end
$$;

select cron.schedule(
    'platform-media-cleanup',
    '* * * * *',
    $job$
    select net.http_post(
        url := rtrim((select decrypted_secret from vault.decrypted_secrets
            where name = 'platform_cleanup_project_url'), '/') || '/functions/v1/platform-cleanup',
        headers := jsonb_build_object(
            'Content-Type', 'application/json',
            'X-Platform-Cleanup-Key', (select decrypted_secret from vault.decrypted_secrets
                where name = 'platform_cleanup_job_key')
        ),
        timeout_milliseconds := 30000
    );
    $job$
);
commit;
