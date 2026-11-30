begin;

create schema platform_private;
revoke all on schema platform_private from public;
grant usage on schema platform_private to anon, authenticated, service_role;

create table public.platform_profiles (
    id uuid primary key references auth.users (id) on delete cascade,
    nickname text not null check (nickname = btrim(nickname) and char_length(nickname) between 1 and 40)
);
create unique index platform_profiles_nickname_key on public.platform_profiles (lower(nickname));

create table public.platform_account_details (
    user_id uuid primary key references auth.users (id) on delete cascade,
    banned_at timestamptz
);

create table public.platform_consents (
    user_id uuid not null references auth.users (id) on delete cascade,
    agreement text not null check (agreement in ('overseas_data', 'community_rules')),
    version text not null check (char_length(btrim(version)) > 0),
    agreed_at timestamptz not null default now(),
    primary key (user_id, agreement, version)
);

create table platform_private.admins (
    user_id uuid primary key references auth.users (id) on delete cascade
);

create table public.platform_posts (
    id uuid primary key default gen_random_uuid(),
    author_id uuid references public.platform_profiles (id) on delete set null,
    title text,
    body text not null check (char_length(btrim(body)) > 0),
    company_tags text[] not null default '{}',
    status text not null default 'draft' check (status in ('draft', 'published', 'hidden')),
    created_at timestamptz not null default now(),
    edited_at timestamptz
);
create index platform_posts_latest on public.platform_posts (created_at desc, id desc)
    where status = 'published';
create index platform_posts_author on public.platform_posts (author_id);

create table public.platform_comments (
    id uuid primary key default gen_random_uuid(),
    post_id uuid not null references public.platform_posts (id) on delete cascade,
    author_id uuid references public.platform_profiles (id) on delete set null,
    parent_id uuid,
    reply_to_user_id uuid references public.platform_profiles (id) on delete set null,
    body text,
    status text not null default 'published' check (status in ('published', 'hidden', 'deleted')),
    created_at timestamptz not null default now(),
    unique (post_id, id),
    foreign key (post_id, parent_id) references public.platform_comments (post_id, id) on delete cascade,
    check (parent_id is distinct from id),
    check (
        (status = 'deleted' and body is null)
        or (status <> 'deleted' and body is not null and char_length(btrim(body)) > 0)
    )
);
create index platform_comments_thread on public.platform_comments (post_id, parent_id, created_at);
create index platform_comments_author on public.platform_comments (author_id);

create table public.platform_media (
    id uuid primary key default gen_random_uuid(),
    profile_id uuid unique references public.platform_profiles (id) on delete cascade,
    post_id uuid references public.platform_posts (id) on delete cascade,
    position smallint,
    unique (post_id, position),
    check (
        (profile_id is not null and post_id is null and position is null)
        or (profile_id is null and post_id is not null and position is not null and position between 1 and 3)
    )
);

create table public.platform_polls (
    id uuid primary key default gen_random_uuid(),
    post_id uuid not null unique references public.platform_posts (id) on delete cascade,
    question text not null check (char_length(btrim(question)) > 0),
    closes_at timestamptz not null
);
create table public.platform_poll_options (
    id uuid primary key default gen_random_uuid(),
    poll_id uuid not null references public.platform_polls (id) on delete cascade,
    position smallint not null check (position between 1 and 4),
    label text not null check (char_length(btrim(label)) > 0),
    unique (poll_id, id),
    unique (poll_id, position)
);
create table platform_private.votes (
    id uuid primary key default gen_random_uuid(),
    poll_id uuid not null,
    option_id uuid not null,
    voter_id uuid references auth.users (id) on delete set null,
    unique (poll_id, voter_id),
    foreign key (poll_id, option_id) references public.platform_poll_options (poll_id, id) on delete cascade
);

create table platform_private.likes (
    id uuid primary key default gen_random_uuid(),
    post_id uuid not null references public.platform_posts (id) on delete cascade,
    user_id uuid references auth.users (id) on delete set null,
    unique (post_id, user_id)
);

create table public.platform_favorites (
    user_id uuid not null references auth.users (id) on delete cascade,
    post_id uuid not null references public.platform_posts (id) on delete cascade,
    created_at timestamptz not null default now(),
    primary key (user_id, post_id)
);
create table public.platform_follows (
    user_id uuid not null references auth.users (id) on delete cascade,
    following_id uuid not null references public.platform_profiles (id) on delete cascade,
    created_at timestamptz not null default now(),
    primary key (user_id, following_id),
    check (user_id <> following_id)
);
create index platform_follows_recipient on public.platform_follows (following_id);
create table public.platform_blocks (
    user_id uuid not null references auth.users (id) on delete cascade,
    blocked_id uuid not null references public.platform_profiles (id) on delete cascade,
    created_at timestamptz not null default now(),
    primary key (user_id, blocked_id),
    check (user_id <> blocked_id)
);
create table public.platform_notifications (
    id uuid primary key default gen_random_uuid(),
    recipient_id uuid not null references auth.users (id) on delete cascade,
    actor_id uuid references public.platform_profiles (id) on delete set null,
    event text not null check (event in ('post_comment', 'comment_reply', 'follow')),
    post_id uuid references public.platform_posts (id) on delete cascade,
    comment_id uuid references public.platform_comments (id) on delete cascade,
    created_at timestamptz not null default now(),
    read_at timestamptz
);
create index platform_notifications_inbox on public.platform_notifications (recipient_id, created_at desc);

create table public.platform_reports (
    id uuid primary key default gen_random_uuid(),
    reporter_id uuid references auth.users (id) on delete set null,
    post_id uuid references public.platform_posts (id) on delete cascade,
    comment_id uuid references public.platform_comments (id) on delete cascade,
    profile_id uuid references public.platform_profiles (id) on delete cascade,
    reason text not null check (char_length(btrim(reason)) > 0),
    resolved_at timestamptz,
    created_at timestamptz not null default now(),
    check (num_nonnulls(post_id, comment_id, profile_id) = 1)
);
create unique index platform_reports_per_reporter_target
    on public.platform_reports (reporter_id, post_id, comment_id, profile_id) nulls not distinct
    where reporter_id is not null;
create table public.platform_moderation_log (
    id uuid primary key default gen_random_uuid(),
    moderator_id uuid references auth.users (id) on delete set null,
    target_type text not null check (target_type in ('post', 'comment', 'profile')),
    target_id uuid not null,
    action text not null check (char_length(btrim(action)) > 0),
    created_at timestamptz not null default now()
);
create table platform_private.sensitive_words (
    word text primary key check (char_length(btrim(word)) > 0)
);
create table platform_private.banned_email_fingerprints (
    fingerprint bytea primary key check (octet_length(fingerprint) = 32),
    created_at timestamptz not null default now()
);

alter table platform_private.admins enable row level security;
alter table platform_private.votes enable row level security;
alter table platform_private.likes enable row level security;
alter table platform_private.sensitive_words enable row level security;
alter table platform_private.banned_email_fingerprints enable row level security;

-- These lookups read protected state without exposing private rows through the Data API.
create function platform_private.is_admin()
returns boolean language sql stable security definer set search_path = ''
as $$
    select exists (
        select 1 from platform_private.admins as admin
        where admin.user_id = auth.uid()
    ) and not exists (
        select 1 from public.platform_account_details as account
        where account.user_id = auth.uid() and account.banned_at is not null
    )
$$;

create function platform_private.profile_visible(target uuid)
returns boolean language sql stable security definer set search_path = ''
as $$
    select not exists (
        select 1 from public.platform_account_details as account
        where account.user_id = target and account.banned_at is not null
    )
$$;

create function platform_private.post_visible(target uuid)
returns boolean language sql stable security definer set search_path = ''
as $$
    select exists (
        select 1 from public.platform_posts as post
        where post.id = target and post.status = 'published'
            and platform_private.profile_visible(post.author_id)
    )
$$;

create function platform_private.media_visible(profile uuid, post uuid)
returns boolean language sql stable security definer set search_path = ''
as $$
    select case when profile is not null
        then platform_private.profile_visible(profile)
        else platform_private.post_visible(post)
    end
$$;

create function platform_private.post_stats(target uuid)
returns table (likes bigint, vote_totals jsonb)
language sql stable security definer set search_path = ''
as $$
    select
        (select count(*) from platform_private.likes as liked where liked.post_id = target),
        (
            select (
                select jsonb_object_agg(choice.id, (
                    select count(*) from platform_private.votes as vote
                    where vote.poll_id = poll.id and vote.option_id = choice.id
                ))
                from public.platform_poll_options as choice where choice.poll_id = poll.id
            )
            from public.platform_polls as poll
            where poll.post_id = target and (
                poll.closes_at <= now() or exists (
                    select 1 from platform_private.votes as vote
                    where vote.poll_id = poll.id and vote.voter_id = auth.uid()
                )
            )
        )
    where platform_private.post_visible(target)
$$;

create function public.platform_post_stats(target uuid)
returns table (likes bigint, vote_totals jsonb)
language sql stable security invoker set search_path = ''
as $$ select * from platform_private.post_stats(target) $$;

create function platform_private.profile_counts(target uuid)
returns table (following bigint, followers bigint)
language sql stable security definer set search_path = ''
as $$
    select
        (select count(*) from public.platform_follows where user_id = target),
        (select count(*) from public.platform_follows where following_id = target)
    where platform_private.profile_visible(target)
        and exists (select 1 from public.platform_profiles where id = target)
$$;

create function public.platform_profile_counts(target uuid)
returns table (following bigint, followers bigint)
language sql stable security invoker set search_path = ''
as $$ select * from platform_private.profile_counts(target) $$;

-- The signer can resolve an opaque media ID to a canonical object key only while it is public.
create function public.platform_media_target(target uuid)
returns table (bucket text, object_key text)
language sql stable security invoker set search_path = ''
as $$
    select case when media.profile_id is not null then 'platform-avatars' else 'platform-post-images' end,
        media.id::text
    from public.platform_media as media
    where media.id = target and platform_private.media_visible(media.profile_id, media.post_id)
$$;

create function public.platform_is_admin()
returns boolean language sql stable security invoker set search_path = ''
as $$ select platform_private.is_admin() $$;

-- Supabase projects may grant access to public tables automatically. Establish privileges here.
do $$
declare
    table_name text;
begin
    foreach table_name in array array[
        'platform_profiles', 'platform_account_details', 'platform_consents', 'platform_posts',
        'platform_comments', 'platform_media', 'platform_polls', 'platform_poll_options',
        'platform_favorites', 'platform_follows', 'platform_blocks', 'platform_notifications',
        'platform_reports', 'platform_moderation_log'
    ] loop
        execute format('alter table public.%I enable row level security', table_name);
        execute format('revoke all on public.%I from public, anon, authenticated', table_name);
        execute format('grant select, insert, update, delete on public.%I to service_role', table_name);
    end loop;
end
$$;

revoke all on all tables in schema platform_private from public, anon, authenticated;
grant select, insert, update, delete on all tables in schema platform_private to service_role;

grant select on public.platform_profiles, public.platform_posts, public.platform_comments,
    public.platform_media, public.platform_polls, public.platform_poll_options to anon, authenticated;
grant select on public.platform_account_details, public.platform_consents,
    public.platform_favorites, public.platform_follows, public.platform_blocks,
    public.platform_notifications, public.platform_reports, public.platform_moderation_log to authenticated;

revoke execute on all functions in schema platform_private from public, anon, authenticated, service_role;
grant execute on function platform_private.is_admin() to authenticated;
grant execute on function platform_private.profile_visible(uuid), platform_private.post_visible(uuid),
    platform_private.media_visible(uuid, uuid), platform_private.post_stats(uuid),
    platform_private.profile_counts(uuid) to anon, authenticated, service_role;

revoke execute on function public.platform_post_stats(uuid), public.platform_profile_counts(uuid),
    public.platform_media_target(uuid), public.platform_is_admin() from public, anon, authenticated, service_role;
grant execute on function public.platform_post_stats(uuid), public.platform_profile_counts(uuid) to anon, authenticated;
grant execute on function public.platform_is_admin() to authenticated;
grant execute on function public.platform_media_target(uuid) to service_role;

create policy "Visible profiles" on public.platform_profiles for select to anon, authenticated
    using (platform_private.profile_visible(id));
create policy "Published posts" on public.platform_posts for select to anon, authenticated
    using (status = 'published' and platform_private.profile_visible(author_id));
create policy "Published comments or deleted placeholders" on public.platform_comments
    for select to anon, authenticated
    using (status in ('published', 'deleted') and platform_private.post_visible(post_id)
        and platform_private.profile_visible(author_id));
create policy "Visible media IDs" on public.platform_media for select to anon, authenticated
    using (platform_private.media_visible(profile_id, post_id));
create policy "Published polls" on public.platform_polls for select to anon, authenticated
    using (platform_private.post_visible(post_id));
create policy "Published poll options" on public.platform_poll_options for select to anon, authenticated
    using (exists (select 1 from public.platform_polls where id = poll_id));

create policy "Account owner or administrator" on public.platform_account_details for select to authenticated
    using (user_id = (select auth.uid()) or (select platform_private.is_admin()));
create policy "Consent owner or administrator" on public.platform_consents for select to authenticated
    using (user_id = (select auth.uid()) or (select platform_private.is_admin()));
create policy "Favorite owner" on public.platform_favorites for select to authenticated
    using (user_id = (select auth.uid()));
create policy "Follow list owner" on public.platform_follows for select to authenticated
    using (user_id = (select auth.uid()));
create policy "Block list owner" on public.platform_blocks for select to authenticated
    using (user_id = (select auth.uid()));
create policy "Notification recipient" on public.platform_notifications for select to authenticated
    using (recipient_id = (select auth.uid()));
create policy "Reports for administrators" on public.platform_reports for select to authenticated
    using ((select platform_private.is_admin()));
create policy "Logs for administrators" on public.platform_moderation_log for select to authenticated
    using ((select platform_private.is_admin()));

insert into storage.buckets (id, name, public) values
    ('platform-avatars', 'platform-avatars', false),
    ('platform-post-images', 'platform-post-images', false);

-- End users receive only short-lived URLs from the server, even if another bucket has broad policies.
create policy "Platform media belongs to the server" on storage.objects as restrictive
    for all to anon, authenticated
    using (bucket_id not in ('platform-avatars', 'platform-post-images'))
    with check (bucket_id not in ('platform-avatars', 'platform-post-images'));

commit;
