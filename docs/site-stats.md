# Site stats

The Site stats page shows, for one sub-account:

- visitors and page views for the last 24 hours, 7 days and 30 days
- visitors by day
- where visitors came from, the top pages, and tracked actions (button clicks and steps)
- new contacts by source, from OpenLevel's own contacts

OpenLevel does not track visitors itself. It reads the numbers from a self-hosted [Umami](https://umami.is) database, which is free and open source. Only counts are read. No visitor address or per-person row leaves the stats database.

Without a stats database the page still works: it says stats are not connected and shows new contacts by source.

## New contacts by source

This part needs no setup. Each new contact is counted under:

1. a tag that starts with `src-`, if it has one. `src-instagram` shows as `instagram`. Have your website or signup form add this tag to say where the person came from.
2. otherwise the contact's own source, such as `form:website-quote` or `manual`.

## Connect Umami

You need Umami (v2 or v3) running on Postgres, with your website added to it and its tracking tag on your pages.

### 1. Make a read-only login in the Umami database

Run this in the Umami database as its owner. Choose your own password.

```sql
CREATE ROLE openlevel_stats LOGIN PASSWORD 'choose-a-long-password' CONNECTION LIMIT 10;
ALTER ROLE openlevel_stats SET default_transaction_read_only = on;
ALTER ROLE openlevel_stats SET statement_timeout = '8s';
GRANT CONNECT ON DATABASE umami TO openlevel_stats;
GRANT USAGE ON SCHEMA public TO openlevel_stats;
GRANT SELECT (website_id, name, domain, created_at, deleted_at) ON website TO openlevel_stats;
GRANT SELECT (website_id, session_id, created_at, event_type, event_name, url_path, referrer_domain, hostname)
  ON website_event TO openlevel_stats;
```

The login can read only those columns. It cannot read Umami's users, sessions or share links, and it cannot write.

### 2. Give OpenLevel the connection string

Set this where the API reads its environment, then start the API again:

```sh
SITE_STATS_DATABASE_URL=postgres://openlevel_stats:<password>@<umami database host>:5432/umami
```

The API must be able to reach that host. With Docker, put the API and the Umami database on a shared network.

Leave the variable unset to keep the feature off.

### 3. Choose the website for each sub-account

Sign in as an owner, open **Site stats**, pick the website, and save. You can also paste a link to the full Umami dashboard (a share link works), which adds a "Full dashboard" button.

Only an owner can choose the website. A sub-account sees only the website chosen for it.

### 4. All sites on one page (optional)

An owner sees an **All sites** tab: every website in the stats install with visitors, page views, a 30-day trend, top pages and referrers. It is read once a minute at most (cached in the API).

Set `SITE_STATS_EXPECTED_DOMAINS` (comma-separated, for example `example.com,shop.example.com`) to the domains that should be tracked. Any that no website receives visits for are listed as **Not tracked yet**. A website that is set up but has no visits in 30 days shows **Not tracked** too. One website can cover several domains: the card lists the hostnames that reached it.

If you set up the read-only login before this feature, add the `hostname` column to its grant (the `GRANT SELECT (...) ON website_event` line above), or the overview cannot read it.

## Notes

- Visitors are counted the way Umami counts sessions. A source is where a visit's first page view came from. Visits with no referrer, and clicks between your own pages, count as "Direct or in-app".
- If the stats database is down, the page says stats are not available. The rest of OpenLevel is not affected.
- The local demo (`npm run dev:local`) returns made-up numbers for one demo website, so you can see the page without Umami.
