// 取り決め（docs/minatto.ja.md）どおりに動く、偽の Minatto

export function fakeMinatto({ members = [] } = {}) {
  const cards = new Map();
  const pending = new Map();
  const notify = []; // 回答の後で頼まれた連絡。1回だけ渡す
  const puts = [];
  const messages = [];
  const failures = []; // 次の PUT から順に返す失敗（HTTP の番号か 'network'）
  const state = { lost: 0, polls: 0 };
  let nextId = 0;
  let wake = () => {};
  const reply = (status, json) => ({ ok: status < 300, status, json: async () => json });

  function put(extId, body) {
    puts.push({ ext_id: extId, ...body });
    const failure = failures.shift();
    if (failure === 'network') throw new Error('fetch failed');
    if (failure) return reply(failure, { error: 'failure' });
    let found = cards.get(extId);
    if (!found) {
      if (body.state !== 'open') return reply(409, { error: 'not open' });
      nextId += 1;
      found = { id: nextId, message_id: nextId * 100, seq: 0 };
      cards.set(extId, found);
    }
    if (body.seq < found.seq) return reply(409, { error: 'old', seq: found.seq });
    if (body.seq > found.seq) {
      Object.assign(found, body);
      if (body.answer_result) pending.delete(body.answer_result.answer_id);
    }
    if (state.lost) {
      state.lost -= 1; // 受け取ったが、応答が届かない
      throw new Error('fetch failed');
    }
    return reply(200, {
      id: found.id, message_id: found.message_id, seq: found.seq, requester_in_channel: members.includes(body.requester),
    });
  }

  async function fetchImpl(url, { method, body, signal }) {
    const { pathname } = new URL(url);
    if (method === 'GET') {
      state.polls += 1;
      await new Promise((resolve) => setImmediate(resolve)); // 空回りしても、ほかの処理を止めない
      signal.throwIfAborted();
      if (!pending.size && !notify.length && !state.repeated) {
        await new Promise((resolve, reject) => {
          wake = resolve;
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
      }
      return reply(200, { answers: [...pending.values()], notify: 'notifyShape' in state ? state.notifyShape : state.repeated ?? notify.splice(0) });
    }
    const json = JSON.parse(body);
    if (method === 'PUT') state.onPut?.();
    if (method === 'PUT') return put(pathname.split('/').at(-1), json);
    messages.push({ path: pathname, ...json });
    return reply(201, { message: {}, created: true });
  }

  let answers = 0;
  Object.assign(state, {
    cards, pending, puts, messages, failures, fetchImpl,
    answer(extId, extra = {}) {
      const found = cards.get(extId);
      answers += 1;
      const answer = {
        answer_id: `a${answers}`, ext_id: extId, rev: found?.rev ?? 1, expected: found?.card.expected ?? null,
        decision: 'approve', selected: [], reasons: [], note: '', notify: false,
        by: { name: 'alex' }, auth: 'passkey', answered_at: new Date().toISOString(), ...extra,
      };
      pending.set(answer.answer_id, answer);
      wake();
      return answer;
    },
    notifyLater(...items) {
      notify.push(...items.map(({ answer_id, ext_id, by, auth }) => ({ answer_id, ext_id, by, auth })));
      wake();
    },
    results: () => puts.filter((p) => p.answer_result).map((p) => p.answer_result),
  });
  return state;
}
