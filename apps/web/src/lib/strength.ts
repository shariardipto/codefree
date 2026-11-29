// SPDX-License-Identifier: Apache-2.0
// Passphrase strength (doc/06-crypto.md, setup: at least 12 characters and a score of 3 or more). The checker and
// its dictionaries load only on the vault setup page.
import { MIN_PASSPHRASE_LENGTH } from './vault.js';

export const MIN_SCORE = 3;

export interface Strength {
  score: 0 | 1 | 2 | 3 | 4;
  ok: boolean;
  hint: string;
}

let checker: Promise<(passphrase: string) => { score: number; warning: string | null }> | undefined;

function loadChecker() {
  checker ??= Promise.all([
    import('@zxcvbn-ts/core'),
    import('@zxcvbn-ts/language-common'),
    import('@zxcvbn-ts/language-en'),
  ]).then(([core, common, en]) => {
    const factory = new core.ZxcvbnFactory({
      dictionary: { ...common.dictionary, ...en.dictionary },
      graphs: common.adjacencyGraphs,
      translations: en.translations,
    });
    return (passphrase: string) => {
      const result = factory.check(passphrase);
      return { score: result.score, warning: result.feedback.warning };
    };
  });
  return checker;
}

export async function measure(passphrase: string, userInputs: string[] = []): Promise<Strength> {
  const length = [...passphrase.normalize('NFKC')].length;
  if (length < MIN_PASSPHRASE_LENGTH)
    return {
      score: 0,
      ok: false,
      hint: `Use at least ${MIN_PASSPHRASE_LENGTH} characters (${length} so far).`,
    };
  const check = await loadChecker();
  const lowered = passphrase.toLowerCase();
  const { score, warning } = check(passphrase);
  // Containing your own email or name makes a passphrase guessable.
  const personal = userInputs.some((input) => input.length >= 4 && lowered.includes(input.toLowerCase()));
  const final = (personal ? Math.min(score, 1) : score) as Strength['score'];
  return {
    score: final,
    ok: final >= MIN_SCORE,
    hint:
      final >= MIN_SCORE
        ? 'Strong enough.'
        : personal
          ? "Don't use your name or email."
          : (warning ?? 'Add more words, or make them less common.'),
  };
}
