// SPDX-License-Identifier: Apache-2.0
// The Playground's "Local gateway" panel (doc/07-clients.md, Playground; doc/04-gateway.md, Pairing): ask the
// gateway on this computer, show the code, and wait while the user types it into `codefree gateway pair`.
import type { ItemKeys } from '@codefree/sync';
import { useEffect, useState } from 'react';
import { Button, Field, Notice, Panel } from '../components/ui.js';
import {
  askToPair,
  DEFAULT_GATEWAY_PORT,
  forgetPairing,
  type PairAsk,
  type Pairing,
  POLL_MS,
  pairState,
  savePairing,
  validPort,
} from '../lib/gateway.js';

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function GatewayPanel({
  keys,
  pairing,
  onChange,
}: {
  keys: ItemKeys | null;
  pairing: Pairing | null;
  /** The pairing was saved or forgotten. */
  onChange: () => void;
}) {
  const [port, setPort] = useState(String(DEFAULT_GATEWAY_PORT));
  const [asking, setAsking] = useState<(PairAsk & { port: number }) | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Waits for the user's answer in the terminal. Each check waits for the last; requests stay on this computer.
  useEffect(() => {
    if (!asking || !keys) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      if (stopped) return;
      if (Date.now() > asking.expiresAt) {
        setAsking(null);
        setError('The code expired. Pair again.');
        return;
      }
      try {
        const answer = await pairState(asking.port, asking.id);
        if (stopped) return;
        if (answer.state === 'approved') {
          await savePairing(keys, { port: asking.port, token: answer.token });
          setAsking(null);
          onChange();
          return;
        }
        if (answer.state === 'gone') {
          setAsking(null);
          setError('The gateway refused this page, or the code expired. Pair again.');
          return;
        }
      } catch (e) {
        if (stopped) return;
        setAsking(null);
        setError(messageOf(e));
        return;
      }
      timer = setTimeout(() => void check(), POLL_MS);
    };
    timer = setTimeout(() => void check(), POLL_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [asking, keys, onChange]);

  const portNumber = Number(port);
  const pair = async () => {
    setError(null);
    if (!validPort(portNumber)) {
      setError('Enter the port the gateway listens on (4141 unless you changed it).');
      return;
    }
    setBusy(true);
    try {
      setAsking({ ...(await askToPair(portNumber)), port: portNumber });
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel title="Local gateway">
      {!keys ? (
        <p className="text-sm">Unlock your vault to pair with the gateway on this computer.</p>
      ) : pairing ? (
        <>
          <p className="text-sm">
            Paired with the gateway on port {pairing.port}. Every connection on this computer works here,
            through it.
          </p>
          <p className="text-sm text-zinc-600 dark:text-zinc-400">
            Unpairing forgets the token in this browser. To take it back on the computer too, run{' '}
            <code>codefree tokens revoke</code>.
          </p>
          <div>
            <Button
              variant="secondary"
              onClick={async () => {
                await forgetPairing();
                onChange();
              }}
            >
              Unpair
            </Button>
          </div>
        </>
      ) : asking ? (
        <>
          <p className="text-sm">Your code:</p>
          <output
            className="block font-mono text-2xl font-semibold tracking-widest"
            aria-label="Pairing code"
          >
            {asking.code}
          </output>
          <p className="text-sm">
            In a terminal on this computer, run <code>codefree gateway pair</code> and type this code. It
            lasts two minutes.
          </p>
          <div>
            <Button variant="ghost" onClick={() => setAsking(null)}>
              Cancel
            </Button>
          </div>
        </>
      ) : (
        <>
          <p className="text-sm">
            Use every connection through the codefree gateway on this computer, including providers that don't
            allow calls from a web page.
          </p>
          <Field
            label="Gateway port"
            inputMode="numeric"
            value={port}
            onChange={(e) => setPort(e.target.value)}
          />
          <div>
            <Button onClick={() => void pair()} disabled={busy}>
              Pair with the gateway
            </Button>
          </div>
        </>
      )}
      {error && <Notice tone="error">{error}</Notice>}
    </Panel>
  );
}
