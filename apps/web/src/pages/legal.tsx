// SPDX-License-Identifier: Apache-2.0
// Privacy and Terms: public pages, as sign-in providers require (doc/07-clients.md). They describe what the code
// does (doc/02-architecture.md, doc/05-accounts-sync.md, doc/06-crypto.md). The maintainer reviews the wording.
import type { ReactNode } from 'react';

function Legal({ title, children }: { title: string; children: ReactNode }) {
  return (
    <article className="mx-auto my-10 flex w-full max-w-2xl flex-col gap-4 px-4 leading-relaxed">
      <p>
        <a href="/" className="underline">
          Codefree
        </a>
      </p>
      <h1 className="text-2xl font-semibold">{title}</h1>
      {children}
    </article>
  );
}

const H = ({ children }: { children: ReactNode }) => (
  <h2 className="mt-4 text-lg font-semibold">{children}</h2>
);

export function PrivacyPage() {
  return (
    <Legal title="Privacy">
      <p>
        Codefree is open source. This page says what the hosted service at this address stores, and what it
        never sees.
      </p>
      <H>What Codefree stores</H>
      <ul className="list-disc pl-6">
        <li>
          Your account: the name, email address and picture from Google or GitHub, and which of them you sign
          in with.
        </li>
        <li>
          Your devices and sessions: their names, kinds, when they were last seen, and the network address and
          browser or app each session started from, so you can spot and revoke one that isn't yours.
        </li>
        <li>
          Your settings: the providers you connect and their labels, the models you pick, your profiles and
          aliases, and the commands of your MCP servers (with the names of their variables, not the values).
        </li>
        <li>
          Your provider keys and MCP variable values, encrypted with a key only the service holds. They are
          decrypted only to send them to your own signed-in apps (the CLI, the desktop app, VS Code), the
          website shows only their last four characters, and they are never logged.
        </li>
        <li>
          Daily usage totals your apps send: tokens and requests per day, provider and model, and the balances
          providers report. They are kept about 90 days.
        </li>
        <li>
          Counters for limits and abuse, such as requests per day. The limit on new accounts per network keeps
          only a one-way hash of the address.
        </li>
      </ul>
      <H>What Codefree never sees</H>
      <ul className="list-disc pl-6">
        <li>
          Your prompts and the answers: requests go from your device straight to the provider you chose.
        </li>
        <li>The tokens your tools use to reach Codefree on your computer.</li>
      </ul>
      <H>Where it runs</H>
      <p>
        The service runs on Cloudflare Workers. Sign-in goes through Google or GitHub, under their own privacy
        policies. The providers you connect handle your requests under theirs.
      </p>
      <H>Your choices</H>
      <p>
        You can revoke devices and delete your account in Settings. Deleting it removes your account,
        settings, keys and usage from Codefree. The CLI works without an account at all.
      </p>
      <p>
        Questions: open an issue at{' '}
        <a className="underline" href="https://github.com/shariardipto/codefree" rel="noopener noreferrer">
          github.com/shariardipto/codefree
        </a>
        .
      </p>
    </Legal>
  );
}

export function TermsPage() {
  return (
    <Legal title="Terms">
      <p>Codefree is free, open-source software, offered as is, without warranty of any kind.</p>
      <H>Your keys, your accounts</H>
      <p>
        You bring your own provider keys. Using a provider is between you and that provider, under its terms.
        Codefree doesn't resell, pool or share keys: a key serves only its owner.
      </p>
      <H>Fair use</H>
      <p>
        The hosted service runs on a free plan, with limits on items, devices and requests. Don't try to get
        around them or use the service to harm others; accounts that do may be blocked.
      </p>
      <H>Changes</H>
      <p>The service may change or stop. Your data on your devices, and the CLI, keep working without it.</p>
      <p>
        The source code is at{' '}
        <a className="underline" href="https://github.com/shariardipto/codefree" rel="noopener noreferrer">
          github.com/shariardipto/codefree
        </a>
        .
      </p>
    </Legal>
  );
}
