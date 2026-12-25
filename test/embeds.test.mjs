import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startApp } from '../src/app.mjs';
import { parseEmbed } from '../src/web/embeds.js';

const FIGMA = 'https://www.figma.com/design/AbCdEfGhIjKlMnOpQrStUv/My-File?node-id=1-2&t=secret';
const CANVA = 'https://www.canva.com/design/DAFabcdefgh/TokenTokenToken1/view?utm_content=x';

test('Figma and Canva links are rebuilt from the parts that were checked', () => {
  assert.deepEqual(parseEmbed(FIGMA), {
    service: 'Figma',
    url: 'https://www.figma.com/design/AbCdEfGhIjKlMnOpQrStUv?node-id=1-2',
    src: 'https://embed.figma.com/design/AbCdEfGhIjKlMnOpQrStUv?node-id=1-2&embed-host=swipe-decision-cards',
  });
  assert.equal(parseEmbed('https://figma.com/file/AbCdEfGhIjKlMnOpQrStUv').url, 'https://www.figma.com/design/AbCdEfGhIjKlMnOpQrStUv');
  assert.equal(parseEmbed(CANVA).src, 'https://www.canva.com/design/DAFabcdefgh/TokenTokenToken1/view?embed');
});

test('other links are refused', () => {
  for (const url of [
    'http://www.figma.com/design/AbCdEfGhIjKlMnOpQrStUv',
    'https://www.figma.com.example.com/design/AbCdEfGhIjKlMnOpQrStUv',
    'https://user@www.figma.com/design/AbCdEfGhIjKlMnOpQrStUv',
    'https://www.figma.com:8443/design/AbCdEfGhIjKlMnOpQrStUv',
    'https://www.figma.com/community/file/123',
    'https://www.canva.com/design/DAFabcdefgh/TokenTokenToken1/edit',
    'https://canva.link/abc',
    'https://canva.link/abcd/efgh',
    'https://canva.link.example.com/abcdefgh',
    'javascript:alert(1)',
    '', null, 5,
  ]) assert.equal(parseEmbed(url), null, String(url));
});

test('Canva の短縮リンクは受け付けるが、埋め込まない', () => {
  assert.deepEqual(parseEmbed('https://canva.link/abcdefgh12345?x=1#y'), { service: 'Canva', url: 'https://canva.link/abcdefgh12345', src: null });
});

async function setup(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-embeds-'));
  const apiKeyFile = path.join(dir, 'keys');
  fs.writeFileSync(apiKeyFile, 'test-key\n');
  const app = await startApp({ dataDir: path.join(dir, 'data'), apiKeyFile, mcpPort: 0, webPort: 0, undoSeconds: 0, lang: 'en', auth: 'off', ...options });
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${app.mcpPort}/mcp`), {
    requestInit: { headers: { authorization: 'Bearer test-key' } },
  }));
  t.after(async () => {
    await client.close();
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const call = async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: args });
    return result.isError ? { error: result.content[0].text } : JSON.parse(result.content[0].text);
  };
  await call('update_project', { project: 'design', name: 'Design' });
  const web = `http://127.0.0.1:${app.webPort}`;
  return { client, call, web };
}

const yesno = { project: 'design', guidelines_rev: 1, asker: 'a', title: 't', question: 'q?', yes_label: 'y', no_label: 'n', yes_reason: 'r' };
const compare = {
  project: 'design', guidelines_rev: 1, asker: 'a', kind: 'compare', title: 't', question: 'q?',
  options: [{ value: 'a', label: 'A', embed_url: FIGMA }, { value: 'b', label: 'B', embed_url: CANVA }],
};

test('embeds are off unless the server is started with them', async (t) => {
  const { client, call, web } = await setup(t);
  assert.match((await call('create_card', { ...yesno, embeds: [{ url: FIGMA }] })).error, /--allow-embeds/);
  assert.match((await call('create_card', compare)).error, /--allow-embeds/);
  const { tools } = await client.listTools();
  assert.equal(tools.find((x) => x.name === 'create_card').inputSchema.properties.embeds, undefined);
  assert.doesNotMatch((await fetch(`${web}/`)).headers.get('content-security-policy'), /frame-src/);
  const { card_id: id } = await call('create_card', yesno);
  assert.match((await call('update_card', { card_id: id, patch: { embeds: [{ url: FIGMA }] } })).error, /--allow-embeds/);
});

test('cards keep checked links, and only the page may frame them', async (t) => {
  const { call, web } = await setup(t, { allowEmbeds: true });
  const made = await call('create_card', { ...yesno, embeds: [{ url: FIGMA, label: 'Top' }] });
  assert.ok(made.card_id, JSON.stringify(made));
  assert.deepEqual((await call('get_card', { card_id: made.card_id })).embeds, [{ url: parseEmbed(FIGMA).url, label: 'Top' }]);
  const compared = await call('create_card', compare);
  assert.equal((await call('get_card', { card_id: compared.card_id })).options[1].embed_url, parseEmbed(CANVA).url);
  assert.ok((await call('create_card', { ...yesno, embeds: [{ url: 'https://example.com/' }] })).error);
  assert.ok((await call('create_card', { ...compare, options: [{ ...compare.options[0], upload_id: 'up_0' }, compare.options[1]] })).error);
  assert.match((await fetch(`${web}/`)).headers.get('content-security-policy'), /frame-src https:\/\/embed\.figma\.com/);
  assert.doesNotMatch((await fetch(`${web}/app.js`)).headers.get('content-security-policy'), /frame-src/);
});
