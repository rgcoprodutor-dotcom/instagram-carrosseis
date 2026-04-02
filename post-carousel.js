const { IgApiClient } = require('instagram-private-api');
const { readFileSync, writeFileSync, existsSync } = require('fs');
const { resolve, join } = require('path');
const https = require('https');
const http = require('http');

// --- Config ---
const IG_USERNAME = process.env.IG_USERNAME;
const IG_PASSWORD = process.env.IG_PASSWORD;
const TELEGRAM_TOKEN = process.env.TELEGRAM_TOKEN;
const TELEGRAM_CHAT = process.env.TELEGRAM_CHAT;
const GITHUB_TOKEN = process.env.GH_TOKEN;
const REPO = 'rgcoprodutor-dotcom/instagram-carrosseis';

// --- Helpers ---
function fetchBuffer(url) {
  return new Promise((resolve, reject) => {
    const client = url.startsWith('https') ? https : http;
    client.get(url, { headers: { 'User-Agent': 'Mozilla/5.0' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        return fetchBuffer(res.headers.location).then(resolve).catch(reject);
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    }).on('error', reject);
  });
}

function fetchJSON(url, options = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const reqOptions = {
      hostname: parsed.hostname,
      path: parsed.pathname + parsed.search,
      method: options.method || 'GET',
      headers: {
        'User-Agent': 'Mozilla/5.0',
        'Accept': 'application/vnd.github.v3+json',
        ...options.headers,
      },
    };
    const req = https.request(reqOptions, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString())); }
        catch (e) { resolve(Buffer.concat(chunks).toString()); }
      });
    });
    req.on('error', reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

async function sendTelegram(text) {
  const url = `https://api.telegram.org/bot${TELEGRAM_TOKEN}/sendMessage`;
  const data = JSON.stringify({ chat_id: TELEGRAM_CHAT, text, parse_mode: 'Markdown' });
  return new Promise((resolve, reject) => {
    const req = https.request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks).toString()));
    });
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

async function getManifest() {
  const url = `https://api.github.com/repos/${REPO}/contents/manifest.json`;
  const resp = await fetchJSON(url, {
    headers: { Authorization: `token ${GITHUB_TOKEN}` },
  });
  const content = Buffer.from(resp.content, 'base64').toString();
  return { data: JSON.parse(content), sha: resp.sha };
}

async function updateManifest(data, sha) {
  const url = `https://api.github.com/repos/${REPO}/contents/manifest.json`;
  const body = JSON.stringify({
    message: `Carrossel #${String(data.next_carousel).padStart(3, '0')} postado`,
    content: Buffer.from(JSON.stringify(data, null, 2)).toString('base64'),
    sha,
  });
  return fetchJSON(url, {
    method: 'PUT',
    headers: {
      Authorization: `token ${GITHUB_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body,
  });
}

// --- Gerar legenda a partir do slide 1 ---
function generateCaption(carouselName) {
  // Legenda padrão devocional
  return `${carouselName}

Salva, compartilha e me segue pra estar junto no devocional Ouvindo o coração de Deus — de segunda a sexta, às 7h30 da manhã. 🙏

#fé #jesus #cristo #devocional #espiritualidade #reinodedeus #vidacrista #reflexao #palavradedeus #carrossel`;
}

// --- Main ---
async function main() {
  console.log('Iniciando postagem de carrossel...');

  // 1. Ler manifest
  const { data: manifest, sha } = await getManifest();
  const nextNum = manifest.next_carousel;
  const paddedNum = String(nextNum).padStart(3, '0');
  const carouselKey = String(nextNum);
  const carousel = manifest.carousels[carouselKey];

  if (!carousel || carousel.posted) {
    const msg = `⚠️ *JARVIS*: Carrossel #${paddedNum} já foi postado ou não existe. Fila pode estar vazia!`;
    console.log(msg);
    await sendTelegram(msg);
    process.exit(1);
  }

  console.log(`Postando: ${carousel.name}`);

  // 2. Baixar imagens
  const baseUrl = manifest.image_base_url;
  const folderName = carousel.name; // "Carrossel #003"
  const encodedFolder = encodeURIComponent(folderName);
  const slideBuffers = [];

  for (let i = 1; i <= carousel.slides; i++) {
    const slideNum = String(i).padStart(2, '0');
    const url = `${baseUrl}/${encodedFolder}/slide_${slideNum}.jpg`;
    console.log(`Baixando slide ${slideNum}...`);
    const buf = await fetchBuffer(url);
    slideBuffers.push(buf);
  }

  console.log(`${slideBuffers.length} slides baixados.`);

  // 3. Login Instagram
  const ig = new IgApiClient();
  ig.state.generateDevice(IG_USERNAME);

  // Restaurar sessão se existir
  const sessionFile = resolve(__dirname, 'ig-session.json');
  if (existsSync(sessionFile)) {
    try {
      const saved = JSON.parse(readFileSync(sessionFile, 'utf-8'));
      await ig.state.deserialize(saved);
      console.log('Sessão restaurada');
    } catch (e) {
      console.log('Sessão inválida, fazendo login...');
    }
  }

  try {
    await ig.account.currentUser();
    console.log('Sessão válida');
  } catch {
    console.log('Fazendo login no Instagram...');
    await ig.simulate.preLoginFlow();
    await ig.account.login(IG_USERNAME, IG_PASSWORD);
    await ig.simulate.postLoginFlow();
    console.log('Login OK');
  }

  // Salvar sessão
  const serialized = await ig.state.serialize();
  delete serialized.constants;
  writeFileSync(sessionFile, JSON.stringify(serialized));

  // 4. Postar carrossel
  const caption = generateCaption(carousel.name);
  console.log('Publicando carrossel no Instagram...');

  const publishResult = await ig.publish.album({
    items: slideBuffers.map((buf) => ({
      file: buf,
    })),
    caption,
  });

  console.log('Publicado! Media ID:', publishResult.media.id);

  // 5. Atualizar manifest
  manifest.carousels[carouselKey].posted = true;
  manifest.carousels[carouselKey].posted_at = new Date().toISOString();
  manifest.carousels[carouselKey].media_id = publishResult.media.id;

  // Encontrar próximo não postado
  const nums = Object.keys(manifest.carousels).map(Number).sort((a, b) => a - b);
  const nextUnposted = nums.find(n => !manifest.carousels[String(n)].posted);
  manifest.next_carousel = nextUnposted || null;

  await updateManifest(manifest, sha);
  console.log('Manifest atualizado no GitHub');

  // 6. Contar restantes
  const remaining = nums.filter(n => !manifest.carousels[String(n)].posted).length;

  // 7. Telegram
  let alertExtra = '';
  if (remaining <= 3 && remaining > 2) alertExtra = '\n⚠️ Restam apenas *3 carrosséis*. Crie mais em breve!';
  if (remaining === 2) alertExtra = '\n⚠️⚠️ Restam apenas *2 carrosséis*. Crie mais LOGO!';
  if (remaining === 1) alertExtra = '\n🚨🚨🚨 Resta apenas *1 carrossel*! Depois desse, NÃO TEM MAIS!';
  if (remaining === 0) alertExtra = '\n🚨 *EMERGÊNCIA*: ZERO carrosséis restantes! O próximo horário vai falhar!';

  const hora = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' });
  await sendTelegram(`✅ *${carousel.name}* postado no Instagram às ${hora}! Restam *${remaining} carrosséis* na fila.${alertExtra}`);

  console.log(`Concluído! Restam ${remaining} carrosséis.`);
}

main().catch(async (err) => {
  console.error('ERRO:', err.message);
  try {
    await sendTelegram(`❌ *ERRO JARVIS*: Falha ao postar carrossel. Erro: ${err.message}`);
  } catch (e) {
    console.error('Erro ao enviar Telegram:', e.message);
  }
  process.exit(1);
});
