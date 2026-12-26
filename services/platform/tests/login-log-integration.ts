import { call, ensure } from "./community-fixture.ts";

const status = JSON.parse(await Deno.readTextFile(Deno.args[0]));
const { DB_URL, MAILPIT_URL } = status.env ?? status;
const db = new URL(DB_URL);
const mailbox = new URL(MAILPIT_URL);
const loopback = (url: URL) =>
  ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
ensure(
  loopback(db) && loopback(mailbox),
  "Use a disposable local database and inbox",
);
const docker = Deno.args.includes("--docker");

async function sql(query: string) {
  const args = docker
    ? [
      "exec",
      "supabase_db_resume-platform",
      "psql",
      "-U",
      "postgres",
      "-d",
      "postgres",
    ]
    : [
      "-h",
      db.hostname,
      "-p",
      db.port,
      "-U",
      db.username,
      "-d",
      db.pathname.slice(1),
    ];
  const result = await new Deno.Command(docker ? "docker" : "psql", {
    args: [...args, "-XqAt", "-v", "ON_ERROR_STOP=1", "-c", query],
    env: docker ? undefined : { PGPASSWORD: decodeURIComponent(db.password) },
  }).output();
  ensure(result.success, "Login fixture query failed");
  return new TextDecoder().decode(result.stdout).trim();
}

const email = `login-log-${crypto.randomUUID()}@example.test`;
const password = crypto.randomUUID();
const created = await call("/auth/v1/admin/users", {
  admin: true,
  write: { email, password, email_confirm: true },
});
ensure(
  created.ok,
  `Synthetic Auth account creation returned ${created.status}`,
);
const { id } = await created.json();
ensure(/^[0-9a-f-]{36}$/.test(id), "Auth account UUID was invalid");
const records = () =>
  sql(
    `select count(*) from platform_private.login_log where account_id = '${id}'`,
  );
const logIn = (value: string) =>
  call("/auth/v1/token?grant_type=password", {
    write: { email, password: value },
  });
let deleted = false;
try {
  ensure(await records() === "0", "Account creation fabricated a login");
  const failed = await logIn(crypto.randomUUID());
  ensure(
    failed.status === 400,
    `Unexpected rejected login status ${failed.status}`,
  );
  ensure(await records() === "0", "A rejected login was recorded");

  const login = await logIn(password);
  ensure(login.ok, `Auth login returned ${login.status}`);
  const first = await login.json();
  ensure(
    await records() === "1",
    "Successful login did not create exactly one record",
  );
  const matchesSession = await sql(
    `select count(*) from platform_private.login_log log
      join auth.sessions session on session.user_id = log.account_id
      and session.created_at = log.signed_in_at where log.account_id = '${id}'`,
  );
  ensure(
    matchesSession === "1",
    "Recorded login time disagrees with Auth session time",
  );

  const refreshed = await call("/auth/v1/token?grant_type=refresh_token", {
    write: { refresh_token: first.refresh_token },
  });
  ensure(refreshed.ok, `Auth refresh returned ${refreshed.status}`);
  const renewed = await refreshed.json();
  ensure(await records() === "1", "A token refresh was recorded as a login");

  const requested = await call("/auth/v1/otp", {
    write: { email, create_user: false },
  });
  ensure(requested.ok, `OTP request returned ${requested.status}`);
  ensure(await records() === "1", "Requesting an OTP was recorded as a login");
  let code: string | undefined;
  for (let attempt = 0; attempt < 20 && !code; attempt++) {
    const lookup = await fetch(
      `${mailbox.origin}/api/v1/search?query=${
        encodeURIComponent("to:" + email)
      }`,
    );
    const messages = await lookup.json();
    const mail = messages.messages?.[0];
    if (mail) {
      const message =
        await (await fetch(`${mailbox.origin}/api/v1/message/${mail.ID}`))
          .json();
      code = message.HTML?.match(/<strong>([0-9]{6})<\/strong>/)?.[1];
    }
    if (!code) await new Promise((resolve) => setTimeout(resolve, 250));
  }
  ensure(code, "Missing synthetic login OTP in local mailbox");
  const secondLogin = await call("/auth/v1/verify", {
    write: { email, token: code, type: "email" },
  });
  ensure(secondLogin.ok, `OTP verification returned ${secondLogin.status}`);
  ensure(
    await records() === "2",
    "A separate successful login was not recorded",
  );
  const anonymous = await call("/rest/v1/login_log", {
    headers: { "Accept-Profile": "platform_private" },
  });
  const authenticated = await call("/rest/v1/login_log", {
    headers: { "Accept-Profile": "platform_private" },
    session: renewed.access_token,
  });
  ensure(
    !anonymous.ok && !authenticated.ok,
    "Login records were exposed through REST",
  );

  const signedOut = await call("/auth/v1/logout", {
    method: "POST",
    session: renewed.access_token,
  });
  ensure(signedOut.ok, `Auth logout returned ${signedOut.status}`);
  ensure(await records() === "2", "Signing out removed retained records");

  const anonymousBefore = Number(
    await sql(
      "select count(*) from platform_private.login_log where account_id is null",
    ),
  );
  const removal = await call(`/auth/v1/admin/users/${id}`, {
    admin: true,
    method: "DELETE",
  });
  ensure(removal.ok, `Auth account deletion returned ${removal.status}`);
  deleted = true;
  ensure(await records() === "0", "Account deletion kept the account UUID");
  ensure(
    Number(
      await sql(
        "select count(*) from platform_private.login_log where account_id is null",
      ),
    ) === anonymousBefore + 2,
    "Account deletion did not retain exactly two detached events",
  );
  console.log(
    "Login log: failed login 0, successful login 1, refresh 1, OTP request 1, OTP verification 2, REST denied, logout retained, deletion detached 2.",
  );
} finally {
  if (!deleted) {
    await call(`/auth/v1/admin/users/${id}`, { admin: true, method: "DELETE" });
  }
}
