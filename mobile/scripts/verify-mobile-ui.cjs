const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const assert = require('node:assert/strict');
const esbuild = require('esbuild');
const { chromium } = require('playwright');
const { PNG } = require('pngjs');

// Inspect the rendered REF-ORB-B and its actual parent, never a hard-coded
// screenshot colour. 36% is outside the rim but inside the setup viewport.
async function checkOrbEdges(container, count) {
  const art = container.getByTestId('nebula-home-approved-art');
  await art.first().waitFor();
  assert.equal(await art.count(), count);
  for (const orb of await art.all()) {
    const surface = await orb.evaluate(async el => {
      await el.querySelector('img')?.decode();
      for (let node = el.parentElement; node; node = node.parentElement) {
        const color = getComputedStyle(node).backgroundColor;
        if (color.startsWith('rgb(')) return color.match(/\d+/g).map(Number);
      }
    });
    assert.ok(surface, 'The orb must have an opaque host surface');
    const { width, height, data } = PNG.sync.read(await orb.screenshot({ scale: 'css', animations: 'disabled' }));
    const distance = (x, y) => {
      const offset = (Math.floor(y * height) * width + Math.floor(x * width)) * 4;
      return Math.max(...surface.map((channel, i) => Math.abs(channel - data[offset + i])));
    };
    assert.ok(distance(.5, .5) > 30, 'The approved orb must remain visible');
    for (let n = 0; n < 8; n++) {
      const a = n * Math.PI / 4;
      assert.ok(distance(.5 + .36 * Math.cos(a), .5 + .36 * Math.sin(a)) <= 2,
        `Visible poster edge at ${width}px, sample ${n}, expected ${surface}`);
    }
  }
}
const root = path.resolve(__dirname, '..');
const qa = path.join(root, 'qa');
const output = fs.mkdtempSync(path.join(os.tmpdir(), 'persai-mobile-ui-'));
(async () => {
  await esbuild.build({ entryPoints: [path.join(qa, 'entry.tsx')], bundle: true, jsx: 'automatic', outdir: output, platform: 'browser', format: 'iife', define: { global: 'globalThis', __DEV__: 'false', 'process.env.NODE_ENV': '"production"' }, mainFields: ['browser', 'module', 'main'], resolveExtensions: ['.web.tsx', '.web.ts', '.web.js', '.tsx', '.ts', '.jsx', '.js'], loader: { '.js': 'jsx', '.png': 'file', '.ttf': 'file' }, plugins: [{ name: 'native-fixtures', setup(build) {
    build.onResolve({ filter: /^react-native$/ }, () => ({ path: path.join(qa, 'native.ts') }));
    build.onResolve({ filter: /^react-native-safe-area-context$/ }, () => ({ path: path.join(qa, 'safe-area.tsx') }));
    build.onResolve({ filter: /^\.\/conversations$/ }, args => args.importer.includes('/direct-agent/') ? ({ path: path.join(qa, 'conversations.ts') }) : undefined);
    build.onResolve({ filter: /^\.\/memory$/ }, args => args.importer.endsWith('/direct-agent/agent-host.ts')
      ? ({ path: path.join(qa, 'agent-memory.ts') }) : undefined);
    build.onResolve({ filter: /^\.\.\/media\/attachments$/ }, args =>
      args.importer.includes('/screens/MemoryImportScreen.') ? ({ path: path.join(qa, 'media-attachments.ts') }) : undefined);
    build.onResolve({ filter: /^\.\/attachments$/ }, args => /media\/(MemoryCover|AttachmentView|AppendNoteAttachments)\./.test(args.importer) ? ({ path: path.join(qa, 'memory-previews.ts') }) : undefined);
    build.onResolve({ filter: /^\.\/storage$/ }, args => args.importer.includes('/local-memory/') ? ({ path: path.join(qa, 'adapters.tsx') }) : undefined);
    build.onResolve({ filter: /local-memory\/storage$/ }, () => ({ path: path.join(qa, 'adapters.tsx') }));
    build.onResolve({ filter: /local-memory\/repository$/ }, () => ({ path: path.join(qa, 'repository.ts') }));
    // expo-font's web build imports Node's AsyncLocalStorage for server rendering.
    build.onResolve({ filter: /^node:async_hooks$/ }, () => ({ path: path.join(qa, 'adapters.tsx') }));
    build.onResolve({ filter: /^react-native-(executorch|audio-api|blob-util)$/ }, () => ({ path: path.join(qa, 'adapters.tsx') }));
    build.onResolve({ filter: /^expo-(secure-store|local-authentication|constants|file-system(?:\/legacy)?|sharing|document-picker|video|image-manipulator|speech-recognition)$/ }, () => ({ path: path.join(qa, 'adapters.tsx') }));
  } }] });
  fs.writeFileSync(path.join(output, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body,#root{height:100%;margin:0}#root{display:flex;flex-direction:column}*{box-sizing:border-box}body{font-family:Arial,sans-serif}</style></head><body><div id="root"></div><script>window.process={env:{NODE_ENV:"production",EXPO_OS:"web"}}</script><script src="entry.js"></script></body></html>');
  const server = http.createServer((req, res) => {
    const name = decodeURIComponent((req.url || '/').split('?')[0]);
    const file = path.join(output, name === '/' ? 'index.html' : path.basename(name));
    if (!fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
    res.setHeader('Content-Type', file.endsWith('.html') ? 'text/html' : file.endsWith('.js') ? 'text/javascript; charset=utf-8' : file.endsWith('.png') ? 'image/png' : 'application/octet-stream'); fs.createReadStream(file).pipe(res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  let currentPage;
  try {
  browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}), args: ['--no-sandbox'] });
    if (process.env.SCREENSHOT_DIR) fs.mkdirSync(process.env.SCREENSHOT_DIR, { recursive: true });
    for (const width of process.env.UI_WIDTHS ? process.env.UI_WIDTHS.split(",").map(Number) : [320, 360, 390, 430, 768]) {
      // The first-run path uses exactly one external POST, to a fake provider.
      if(width!==768){
        const fresh=await browser.newPage({viewport:{width,height:844},reducedMotion:"reduce"});
        currentPage=fresh;
        fresh.setDefaultTimeout(7500);
        const first=label=>fresh.getByLabel(label,{exact:true});
        const capture=async name=>{
          if(process.env.SCREENSHOT_DIR)await fresh.screenshot({animations:"disabled",path:path.join(process.env.SCREENSHOT_DIR,"setup-"+name+"-"+width+".png")});
        };
        const probes=[];
        await fresh.route("https://**/*",route=>{
          probes.push(route.request().postDataJSON());
          return route.fulfill({json:{choices:[{message:{role:"assistant",content:"Здравствуйте! Чем могу помочь?"}}]}});
        });
        await fresh.goto("http://127.0.0.1:"+server.address().port+"/?fresh"+(width===360?"&light":""));
        await first("Начать настройку").waitFor();
        await checkOrbEdges(fresh.getByTestId('setup-welcome'), 2);
        await capture("welcome");
        await first("Пример с документом").click();
        await fresh.getByText(/До 15 мая/).waitFor();
        await first("Пример с ключами").click();
        if(width===360){
          await first("Восстановить из резервной копии").click();
          await first("Код восстановления для импорта").waitFor();
          await first("Вернуться без восстановления").click();
          await first("Начать настройку").click();
          await first("Пока пользоваться без ИИ").click();
          await first("Открыть память").waitFor();
          await fresh.getByRole("button",{name:"Пропустить",exact:true}).last().click();await first("Открыть настройки").waitFor();
          await fresh.reload();await first("Открыть настройки").waitFor();
          assert.deepEqual(probes,[]);
        }else{
          await first("Начать настройку").click();
          await first("У меня уже есть API-ключ").waitFor();await capture("assistant");
          await first("У меня уже есть API-ключ").click();
          await first("DeepSeek").click();
          await first("API-ключ LLM").fill("demo-qa");
          await capture("connect");
          await first("Проверить подключение").click();
          await first("Отмена").click();
          assert.deepEqual(probes,[]);
          await first("Проверить подключение").click();await first("Отправить тест").click();
          await first("Сохранить и использовать").waitFor();await capture("connected");
          assert.equal(probes.length,1);assert.equal(probes[0].messages.length,1);assert(!probes[0].tools);
          await first("Сохранить и использовать").click();
          await first("Попробовать в чате").waitFor();await capture("saved");
          if(width===320){
            await first("Продолжить настройку").click();
            await first("Все настройки памяти").waitFor();await capture("quickmemory");
            await first("Продолжить").click();
            await first("Общаться голосом").waitFor();await capture("options");
            await first("Искать фотографии").click();
            await first("Попробовать поиск в чате").waitFor();
            await first("Готово").click();
            await fresh.getByTestId("setup-options").getByLabel("Позже",{exact:true}).click();
          }else await first("Попробовать в чате").click();
          const phrase="Запомни, что запасные ключи лежат в верхнем ящике.";
          await first(phrase).waitFor();await capture("examples");
          await first(phrase).click();
          const draft=first("Сообщение ассистенту");
          await draft.waitFor();assert.equal(await draft.inputValue(),phrase);
          await capture("example");
          await fresh.reload();await draft.waitFor();assert.equal(await draft.inputValue(),"");
          assert.equal(probes.length,1);
        }
        await fresh.close();
        console.log("PASS guided setup "+width);
      }
      if(width===320){
        const doc=await browser.newPage({viewport:{width,height:800}});
        currentPage=doc;
        doc.setDefaultTimeout(7500);
        const click=label=>doc.getByLabel(label,{exact:true}).click();
        const calls=[];
        await doc.route("https://**/*",async route=>{
          calls.push(route.request().postDataJSON());
          if(calls.length===1)return route.fulfill({status:400,json:{error:{message:"test interruption"}}});
          await route.fulfill({json:{status:"completed",output:[{type:"message",
            content:[{type:"output_text",text:"Сверка завершена"}]}]}});
        });
        await doc.goto("http://127.0.0.1:"+server.address().port);
        await click("Открыть настройки");await click("Модели и подключения");
        await doc.getByLabel("API-ключ LLM",{exact:true}).fill("qa-doc-key");
        await doc.getByLabel("Название модели",{exact:true}).fill("gpt-4.1");
        await doc.getByText("Сохранить настройки",{exact:true}).click();
        await doc.getByLabel(/Чат, back/i).click();
        await doc.evaluate(()=>{window.__reviewDocument=true;window.__longDocument="Д".repeat(25000);});
        const question=doc.getByLabel("Сообщение ассистенту",{exact:true});
        await question.fill("Сравни пункты договора");
        await click("Прикрепить файл к сообщению");await click("Документ");
        await doc.getByLabel("Убрать вложение note.txt",{exact:true}).waitFor();
        async function decide(index){
          await doc.waitForFunction(()=>window.__pendingAlert);
          const message=await doc.evaluate(()=>window.__pendingAlert.message);
          assert.match(message,/gpt-4.1.*api\.openai\.com/);
          assert.match(message,/25\s?000/);
          assert.doesNotMatch(message,/qa-doc-key/);
          await doc.evaluate(i=>{
            const choice=window.__pendingAlert.buttons[i];delete window.__pendingAlert;choice.onPress();
          },index);
          return message;
        }
        await click("Отправить запрос");
        const plan=await decide(1);
        await doc.getByLabel("Повторить последний запрос",{exact:true}).waitFor();
        assert.equal(calls.length,1);
        const unsent="План на следующие выходные";
        await question.fill(unsent);
        await click("Повторить последний запрос");assert.equal(await decide(0),plan);
        assert.equal(calls.length,1);
        await click("Повторить последний запрос");assert.equal(await decide(1),plan);
        await doc.getByText("Сверка завершена",{exact:true}).waitFor();
        assert.equal(calls.length,1+Number(plan.match(/до (\d+) вызовов/)[1]));
        assert(!JSON.stringify(calls).includes(unsent));
        assert.equal(await question.inputValue(),unsent);
        console.log("PASS 320px: original document reviewed again after failure, free cancellation, one retry, next draft retained");
        await doc.close();
      }
      const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: width === 390 ? "dark" : "light" });
      currentPage = page;
      const errors = []; page.on('pageerror', error => { errors.push(error.message); console.error('UI runtime:', error.message); if (process.env.GITHUB_ACTIONS) console.log('::warning title=UI runtime::' + String(error.message).slice(0, 500).replace(/\n/g, '%0A')); });
      // Browser layout check for enlarged text; native font scaling and TalkBack remain device checks.
      async function captureAction(name, label, screen = page) {
        if (!process.env.SCREENSHOT_DIR) return;
        const button = screen.getByLabel(label, {exact:true}).first();
        await button.click({trial:true});
        const capture = suffix => screen.screenshot({animations:"disabled", path:path.join(process.env.SCREENSHOT_DIR, name+"-"+width+suffix+".png")});
        await capture("");
        if (width > 360) return;
        await screen.evaluate(() => {
          const texts = [...document.querySelectorAll('div,span,textarea')].filter(el =>
            [...el.childNodes].some(node => node.nodeType === 3 && node.textContent.trim()) || el.tagName === "TEXTAREA");
          window.__qaRestoreText = texts.map(el => [el, el.style.fontSize, el.style.lineHeight]);
          const sizes = texts.map(el => [parseFloat(getComputedStyle(el).fontSize), parseFloat(getComputedStyle(el).lineHeight)]);
          texts.forEach((el,i) => { el.style.fontSize = sizes[i][0]*1.5+"px"; if (sizes[i][1]) el.style.lineHeight = sizes[i][1]*1.5+"px"; });
        });
        try {
          await button.click({trial:true});
          const box = await button.boundingBox();
          assert(box && box.x >= -1 && box.x + box.width <= width + 1, name+" enlarged action exceeds viewport");
          await capture("-large");
        } finally {
          await screen.evaluate(() => {
            for (const [el,size,height] of window.__qaRestoreText) { el.style.fontSize=size; el.style.lineHeight=height; }
            delete window.__qaRestoreText;
          });
        }
      }
      let replyNumber = 0;
      let releaseReply;
      let normalizationCalls = 0;
      let normalizationMode = 'normal';
      let releaseNormalization;
      await page.route('**/v1/chat/completions', async route => {
        const body = route.request().postDataJSON();
        if (body.messages?.[0]?.content?.includes('Ты редактор одной личной заметки')) {
          const input = JSON.parse(body.messages[1].content);
          assert.equal(body.tools, undefined);
          assert.deepEqual(Object.keys(input).sort(), ['instruction', 'note']);
          await route.fulfill({ json: { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ title: input.note.title, body: 'Чеснок, паприка и перец' }) } }] } }); return;
        }
        if (!body.messages?.[0]?.content?.includes('normalized_text')) {
          await route.fulfill({ json: { choices: [{ message: { content: '{"queries":[],"terms":[],"people":[]}' } }] } }); return;
        }
        normalizationCalls++;
        assert.equal(body.tools, undefined, 'Draft correction never receives tools');
        assert.equal(body.messages.length, 2, 'Draft correction never receives conversation history');
        const draft = JSON.parse(body.messages[1].content).draft;
        const mode = normalizationMode;
        if (mode === 'hold') await new Promise(resolve => { releaseNormalization = resolve; });
        if (mode === 'fail') {
          await route.fulfill({ status: 503, json: { error: { message: 'Temporarily unavailable' } } }); return;
        }
        const normalized = draft.trim().charAt(0).toUpperCase() + draft.trim().slice(1) + '.';
        await route.fulfill({ json: { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ normalized_text: normalized }) } }] } }).catch(() => {});
      });
      await page.route('**/v1/responses', async route => {
        replyNumber++;
        if (replyNumber === 1) {
          const body = route.request().postDataJSON();
          assert(JSON.stringify(body.input).includes('Рецепт: индейка'), 'Real Responses transport receives the attached text');
        }
        await new Promise(resolve => { releaseReply = resolve; });
        await route.fulfill({ json: { output: [{ type: 'message', content: [{ type: 'output_text', text: 'Ответ ' + replyNumber }] }] } });
      });
      // Browser speech fixture simulates a prior explicit Settings consent.
      // Consent UI/denial paths have separate Jest tests; never grant in app code.
      await page.addInitScript(() => localStorage.setItem('pia.voice.system-online-consent.v1', 'true'));
      // Hydrate React, AppLock and the REAL conversation repository fixture
      // against a running clock. Freezing timers before AppLock authorization
      // can starve initialization on some Chromium/Node hosts (DEF-5).
      await page.goto(`http://127.0.0.1:${server.address().port}`);
      await page.getByLabel('Сообщение ассистенту', { exact: true }).waitFor({timeout:10000}).catch(async error => { console.error(await page.locator('body').innerText()); throw error; });
      assert.equal(await page.evaluate(() => window.__qa.auth), 1);
      assert.equal(await page.getByLabel('Вкладка Ассистент', { exact: true }).count(), 0);
      // Auto-wait for React Native Web to enable the hydrated composer; a one-shot
       // isEditable() races the session/connection initialization on slower hosts.
       const initialComposer = page.getByLabel('Сообщение ассистенту', { exact: true });
       await initialComposer.fill('', { timeout: 10000 });
       assert.equal(await initialComposer.isEditable(), true);
       // Install controlled time only after the conversation store is ready:
       // UI timeout, session expiry and async-request tests below still use it.
       await page.clock.install();
      const openSettings = () => page.getByLabel('Открыть настройки', { exact: true }).click();
      const openLibrary = () => page.getByRole('button', { name: 'Управление памятью', exact: true }).click();
      const leaveLibrary = () => page.getByLabel('Вернуться в настройки', { exact: true }).click();
      const returnToChat = async () => {
        await page.getByTestId('settings-overview').waitFor();
        await page.getByLabel(/Чат, back/i).click();
        await page.getByLabel('Открыть настройки', { exact: true }).waitFor();
      };
      assert.equal(await page.getByRole('tab').count(), 0, 'Chat is the single root');
      assert.equal(await page.getByLabel('Добавить в память', { exact: true }).count(), 0);
      // Chat itself now clears both gesture and three-button navigation areas.
      for (const bottom of [0, 24, 48]) {
        await page.evaluate(value => window.__insets(value), bottom);
        await page.waitForFunction(value => {
          const box = document.querySelector('[aria-label="Отправить запрос"]').getBoundingClientRect();
          return box.bottom <= innerHeight - value && box.height >= 48;
        }, bottom);
        for (const label of ['История диалогов', 'Новый диалог', 'Открыть настройки', 'Отправить запрос']) {
          const box = await page.getByLabel(label, { exact: true }).boundingBox();
          assert(box.width >= 48 && box.height >= 48 && box.x >= 0 && box.x + box.width <= width &&
            box.y + box.height <= 900 - bottom, label + ' must clear system navigation');
        }
      }
      await initialComposer.fill('Черновик без подключения');
      await page.evaluate(() => window.__insets(24));
      for (let visit = 0; visit < 3; visit++) {
        await openSettings(); await openLibrary();
        await page.getByLabel('Добавить в память', { exact: true }).waitFor();
        assert.equal(await page.getByLabel('Заголовок заметки', { exact: true }).count(), 0, 'The editor is separate from the memory overview');
        await leaveLibrary(); await returnToChat();
        assert.equal(await initialComposer.inputValue(), 'Черновик без подключения');
      }
      await initialComposer.fill("");
      assert.equal(await page.evaluate(() => window.__qa.auth), 1);
      // Connection settings live in Settings, not the status header.
      assert.equal(await page.getByLabel('Выбрать модель и подключение', { exact: true }).count(), 0);
      await page.getByTestId('nebula-home-status').waitFor();
      await openSettings();
      await page.getByLabel('Модели и подключения', { exact: true }).click();
      await page.getByLabel('Название модели', { exact: true }).waitFor();
      await page.clock.runFor(500);
      await page.getByLabel('API-ключ LLM', { exact: true }).fill('qa-key');
      assert.equal(await page.getByLabel(/Учитывать прошлые беседы/).count(),0);
      await page.getByLabel('Название модели', { exact: true }).fill('gpt-4.1');
      await page.getByLabel('Подключение Anthropic', { exact: true }).click();
      await page.getByLabel('Адрес API LLM', { exact: true }).fill('https://gateway.example/v1');
      await page.getByLabel('API-ключ LLM', { exact: true }).fill('qa-anthropic');
      await page.getByLabel('Подключение OpenAI', { exact: true }).click();
      assert.equal(await page.getByLabel('Название модели', { exact: true }).inputValue(), 'gpt-4.1');
      assert.equal(await page.getByLabel('Разрешить чтение локальной памяти', { exact: true }).count(), 0);
      // The contextual connection action is a real Nebula button. A cancelled
      // removal must preserve the selected model and cannot persist anything.
      await page.getByLabel('Удалить подключение', { exact: true }).click();
      await page.getByText('Убрать подключение?', { exact: true }).waitFor();
      // A visible sheet can still be sliding. Measure its reachable, settled
      // action without confirming removal or rounding a smaller target up.
      const removeAction = page.getByLabel('Убрать из списка', { exact: true });
      await removeAction.click({ trial: true });
      const removeBox = await removeAction.boundingBox();
      assert(removeBox && removeBox.height >= 48 && removeBox.x >= 0 && removeBox.x + removeBox.width <= width &&
        removeBox.y >= 0 && removeBox.y + removeBox.height <= page.viewportSize().height,
        'Connection removal confirmation must be a reachable 48dp Nebula button');
      if (process.env.SCREENSHOT_DIR) await page.screenshot({animations:'disabled',path:path.join(process.env.SCREENSHOT_DIR,`connections-remove-${width}.png`)});
      await page.getByLabel('Оставить подключение', { exact: true }).click();
      assert.equal(await page.getByLabel('Название модели', { exact: true }).inputValue(), 'gpt-4.1',
        'Cancel connection removal keeps the edited model');
      await page.getByText('Сохранить настройки', { exact: true }).click();
      await page.getByLabel("Настройки работы с памятью",{exact:true}).click();
      await page.getByText("Дополнительные слова для поиска",{exact:true}).waitFor();
      await page.getByText("Поиск по смыслу",{exact:true}).waitFor();
      await captureAction("memory-access","Учитывать прошлые беседы · OpenAI · gpt-4.1 · api.openai.com");
      const historyGrant=page.getByLabel(/Учитывать прошлые беседы · OpenAI · gpt-4.1 · api.openai.com/);
      await historyGrant.waitFor();
      assert.equal(await historyGrant.isChecked(),false);
      await historyGrant.click();
      await page.getByLabel("Разрешить",{exact:true}).click();
      await page.waitForFunction(()=>document.querySelector('[aria-label^="Учитывать прошлые беседы · OpenAI"]').checked);
      await historyGrant.click();
      await page.waitForFunction(()=>!document.querySelector('[aria-label^="Учитывать прошлые беседы · OpenAI"]').checked);
      await page.getByLabel(/Настройки, back/i).click();
      await returnToChat();
      await page.getByTestId('nebula-home-empty-state').waitFor();
      if (width === 360) {
        await checkOrbEdges(page.getByTestId('nebula-home-header'), 1);
        await checkOrbEdges(page.getByTestId('nebula-home-empty-state'), 1);
      }
      assert.equal(await page.getByLabel('Управление памятью',{exact:true}).count(),0);
      if (process.env.SCREENSHOT_DIR) await page.screenshot({path:path.join(process.env.SCREENSHOT_DIR, `chat-start-${width}.png`)});
      await page.getByLabel('Сообщение ассистенту', { exact: true }).waitFor();
      const prompt = page.getByLabel('Сообщение ассистенту', { exact: true });
      assert.equal(await page.getByLabel('Очистить сообщение', { exact: true }).count(), 0);
      // A photo description is a normal LLM message. No extra hidden
      // local-search shortcut or paid request occurs until the user taps Send.
      await prompt.fill('фото красного велосипеда');
      for(const label of ["Контекст","Только здесь","Прикрепить документ PDF или текст"])
        assert.equal(await page.getByLabel(label,{exact:true}).count(),0);
      await page.getByLabel("Прикрепить файл к сообщению",{exact:true}).click();
      await page.clock.runFor(450);
      await page.getByLabel("Закрыть панель Прикрепить",{exact:true}).click({trial:true});
      let bottom=0;
      for(const option of ["Фото","Аудио","Документ","Другое"]){
        const box=await page.getByLabel(option,{exact:true}).boundingBox();
        assert(box && box.y>=bottom-1 && box.width>=48 && box.height>=48 && box.x>=0 && box.x+box.width<=width+1,option);
        bottom=box.y+box.height;
      }
      await captureAction("chat-attachment-menu","Закрыть панель Прикрепить");
      await page.getByLabel("Закрыть панель Прикрепить",{exact:true}).click();
      await page.clock.runFor(450);
      assert.equal(await prompt.inputValue(),'фото красного велосипеда');
      assert.equal(await page.getByLabel('Поискать в моих фото', {exact:true}).count(),0,
        'There must be no duplicate direct local photo-search button');
      const agentSend=page.getByLabel('Отправить запрос', {exact:true});
      const sendPhotoBox=await agentSend.boundingBox();
      assert(sendPhotoBox && sendPhotoBox.height >= 44 &&
        sendPhotoBox.x >= 0 && sendPhotoBox.x + sendPhotoBox.width <= width,
        'Photo intent uses the same accessible chat Send button');
      assert.equal(await agentSend.isDisabled(),false,
        'Configured LLM should accept a photo-search description');
      assert.equal(replyNumber,0,'Typing a photo description never silently sends a paid model request');
      if (process.env.SCREENSHOT_DIR) await page.screenshot({animations:'disabled',
        path:path.join(process.env.SCREENSHOT_DIR,`chat-photo-agent-route-${width}.png`)});
      await prompt.fill('');

      const showShare = async payloads => {
        await page.evaluate(payloads => { window.__incoming=payloads;window.__qa.androidShare=true;window.__state('active'); },payloads);
        await page.clock.runFor(600);
        await page.getByText('Куда добавить?',{exact:true}).waitFor();
        await page.evaluate(()=>{window.__qa.androidShare=false;});
      };
      await prompt.fill('Мой черновик');
      await showShare([{shareType:'url',value:'https://example.org/shared'}, {shareType:'file',value:'content://provider/shared.txt',mimeType:'text/plain'}]);
      await page.getByLabel('Добавить входящее в чат',{exact:true}).waitFor();
      await page.waitForFunction(()=>!document.querySelector('[aria-label="Добавить входящее в чат"]').disabled);
      const shareCancel = page.getByLabel('Отменить приём материала', {exact:true});
      const shareCancelBox = await shareCancel.boundingBox();
      const shareCancelBorder = await shareCancel.evaluate(el => parseFloat(getComputedStyle(el).borderTopWidth));
      assert(shareCancelBox && shareCancelBox.height >= 22 && shareCancelBox.height <= 30 &&
        shareCancelBorder >= 1 && shareCancelBox.x >= 0 &&
        shareCancelBox.x + shareCancelBox.width <= width,
        'Share Cancel is a visible, framed half-height secondary button inside the viewport');
      if(process.env.SCREENSHOT_DIR) await page.screenshot({animations:'disabled',path:path.join(process.env.SCREENSHOT_DIR,`share-choice-${width}.png`)});
      assert.equal(replyNumber,0,'Share preview does not send');
      await page.getByLabel('Добавить входящее в чат',{exact:true}).click();
      await page.getByLabel('Убрать вложение shared.txt',{exact:true}).waitFor();
      assert.equal(await prompt.inputValue(),'Мой черновик\n\nhttps://example.org/shared','Share appends to existing draft');
      assert.equal(replyNumber,0,'Choosing chat only prepares a draft');
      await page.getByLabel('Убрать вложение shared.txt',{exact:true}).click();
      await showShare([{shareType:'audio',value:'content://provider/voice.mp3',mimeType:'audio/mpeg'}]);
      assert.equal(await page.getByLabel('Добавить входящее в чат',{exact:true}).isDisabled(),true);
      await page.getByLabel('Отменить приём материала',{exact:true}).click();
      assert.equal(await prompt.inputValue(),'Мой черновик\n\nhttps://example.org/shared','Cancel preserves draft');
      await showShare([{shareType:'text',value:'Тестовая входящая заметка'}]);
      const notesBeforeShare=await page.evaluate(()=>localStorage.getItem('qa.notes'));
      await page.getByLabel('Добавить входящее в память',{exact:true}).click();
      await page.getByLabel('Сведения из файла',{exact:true}).waitFor();
      assert.equal(await page.getByLabel('Сведения из файла',{exact:true}).inputValue(),'Тестовая входящая заметка');
      assert.equal(await page.evaluate(()=>localStorage.getItem('qa.notes')),notesBeforeShare,'Choosing memory does not autosave');
      assert.equal(await page.getByLabel(/Выбрать коллекцию|Добавить теги|Определить раздел с ИИ/).count(),0);
      await page.getByLabel(/back/i).click();
      await page.getByLabel('Продолжить редактирование', { exact: true }).waitFor();
      assert.equal(await page.evaluate(()=>localStorage.getItem('qa.notes')), notesBeforeShare,
        'Back to an unsaved import cannot silently save');
      if (process.env.SCREENSHOT_DIR) await page.screenshot({ animations:'disabled',
        path:path.join(process.env.SCREENSHOT_DIR,`import-leave-confirm-${width}.png`) });
      await page.getByLabel('Продолжить редактирование', { exact: true }).click();
      assert.equal(await page.getByLabel('Сведения из файла', { exact: true }).inputValue(), 'Тестовая входящая заметка',
        'Cancelling Back retains the imported draft');
      await page.getByLabel(/back/i).click();
      await page.getByLabel('Закрыть без сохранения', { exact: true }).click();
      await prompt.waitFor();
      await prompt.fill('Длинный черновик\nВторая строка');
      await page.getByLabel('Очистить сообщение', { exact: true }).click();
      assert.equal(await prompt.inputValue(), '');
      // Native/web focus restoration occurs after React removes the clear
      // control and may settle in the next frame when the artwork reflows.
      // Still fail if focus isn't restored: never mask lost IME focus.
      await page.waitForFunction(() => {
        const input = document.querySelector('[aria-label="Сообщение ассистенту"]');
        return input && document.activeElement === input;
      }, null, { timeout: 2500 });
      // A transient focus() is not enough: clear remounts VoiceInput and
      // resizes Nebula's empty state. Focus must survive the next UI frames.
      await page.clock.runFor(120);
      assert.equal(await prompt.evaluate(el => document.activeElement === el), true, 'Clear keeps keyboard focus in the composer after layout settles');
      assert.equal(await page.getByLabel('Очистить сообщение', { exact: true }).count(), 0);
      // The default/system engine must not expose the Whisper-only cleanup
      // control, even after typing. Its normalization request budget stays zero.
      assert.equal(await page.getByLabel('Улучшить текст', { exact: true }).count(), 0,
        'Google/system dictation hides Whisper-only improvement');
      const originalDraft = 'нужно купить молоко и хлеб';
      await prompt.fill(originalDraft);
      assert.equal(await page.getByLabel('Улучшить текст', { exact: true }).count(), 0);
      assert.equal(normalizationCalls, 0, 'Google does not run a cleanup LLM request');
      const micButton = await page.getByTestId('composer-actions').getByLabel('Голосовой ввод', { exact: true }).boundingBox();
      assert(micButton && micButton.width >= 44, 'Microphone remains tappable without improvement');
      let composerRowY = null;
      for (const label of ['Прикрепить файл к сообщению', 'Сделать снимок', 'Голосовой ввод', 'Отправить запрос']) {
        const box = await page.getByTestId('composer-actions').getByLabel(label, { exact: true }).boundingBox();
        assert(box.x >= 0 && box.x + box.width <= width, `Composer action ${label} stays inside the viewport`);
        assert(box.height >= 44, `Composer action ${label} has a usable touch target`);
        if (composerRowY === null) composerRowY = box.y;
        assert(Math.abs(box.y - composerRowY) <= 3, `Composer action ${label} remains in one row at ${width}px`);
      }
      if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.SCREENSHOT_DIR, `draft-google-no-improve-${width}.png`) });
      await page.getByLabel('Очистить сообщение', { exact: true }).click();
      // Clear an active recording, then deliver the service's stale callback.
      await page.evaluate(() => { window.__qa.holdSpeech = true; });
      await page.getByTestId('composer-actions').getByLabel('Голосовой ввод', { exact: true }).click();
      await page.getByLabel('Остановить диктовку', { exact: true }).waitFor();
      assert.equal(await page.getByLabel('Улучшить текст', { exact: true }).count(), 0, 'Google has no cleanup button during dictation');
      await page.evaluate(() => window.__speechEvent('result', { results: [{ transcript: 'Удалить эту диктовку' }], isFinal: false }));
      await page.getByLabel('Очистить сообщение', { exact: true }).click();
      await page.waitForFunction(() => window.__qa.speechAborts === 1);
      await page.evaluate(() => window.__speechEvent('result', { results: [{ transcript: 'Старый результат' }], isFinal: true }));
      assert.equal(await prompt.inputValue(), '', 'A late transcription must not refill a cleared draft');
      await page.evaluate(() => { window.__qa.holdSpeech = false; });
      await page.getByTestId('composer-actions').getByLabel('Голосовой ввод', { exact: true }).click();
      await page.waitForFunction(() => document.querySelector('[aria-label="Сообщение ассистенту"]').value.includes('Купить молоко'));
      assert.equal(replyNumber, 0, 'Dictation never autosends');
      await page.getByLabel('Прикрепить файл к сообщению', { exact:true }).click();
      await page.getByLabel('Документ',{exact:true}).click();
      await page.clock.runFor(100);
      await page.getByLabel('Убрать вложение note.txt', { exact: true }).waitFor();
      const typedBeforePreview = await prompt.inputValue();
      for (const label of ['Сделать снимок', 'Прикрепить файл к сообщению', 'Открыть note.txt', 'Отправить запрос']) {
        const box = await page.getByLabel(label, {exact:true}).boundingBox();
        assert(box && box.width >= 48 && box.height >= 48 && box.x >= 0 && box.x + box.width <= width + 1,
          label+' must remain a named 48dp target inside the composer');
      }
      await page.getByLabel('Открыть note.txt', {exact:true}).click();
      await page.clock.runFor(450);
      await page.getByText('Рецепт: индейка, чеснок, паприка. Запекать до готовности.', {exact:true}).waitFor();
      assert.equal(await page.getByText('PersAI · Защищено',{exact:true}).count(),0,
        'Opening an in-app preview must not cover the chat as if it were backgrounded');
      await captureAction('chat-material-preview','Закрыть панель Вложение');
      await page.getByLabel('Закрыть панель Вложение',{exact:true}).click();
      await page.clock.runFor(450);
      await page.getByLabel('Закрыть панель Вложение',{exact:true}).waitFor({state:'hidden'});
      assert.equal(await prompt.inputValue(),typedBeforePreview,'Returning from preview keeps the edited caption');
      assert.equal(replyNumber, 0, 'Picking and previewing never send to the model');
      await page.getByLabel('Убрать вложение note.txt', { exact: true }).click();
      await page.getByLabel('Прикрепить файл к сообщению', { exact:true }).click();
      await page.getByLabel('Другое',{exact:true}).click();
      await page.clock.runFor(100);
      await page.getByLabel('Убрать вложение note.txt', { exact: true }).waitFor();
      const removeButton = page.getByLabel('Убрать вложение note.txt', { exact: true });
      const attachmentRemoveBox = await removeButton.boundingBox();
      const removeBorder = await removeButton.evaluate(el => parseFloat(getComputedStyle(el).borderTopWidth));
      assert(attachmentRemoveBox && attachmentRemoveBox.height >= 22 && attachmentRemoveBox.height <= 30 &&
        removeBorder >= 1 && attachmentRemoveBox.x >= 0 &&
        attachmentRemoveBox.x + attachmentRemoveBox.width <= width,
        'Attachment Remove is a framed half-height secondary button inside the viewport');
      await page.clock.runFor(6000);
      if (process.env.SCREENSHOT_DIR) await page.screenshot({animations:'disabled', path:path.join(process.env.SCREENSHOT_DIR, `chat-attachment-${width}.png`)});

      // Sending a draft also ends any still-active dictation for that draft.
      await page.evaluate(() => { window.__qa.holdSpeech = true; });
      await page.getByTestId('composer-actions').getByLabel('Голосовой ввод', { exact: true }).click();
      await page.getByLabel('Остановить диктовку', { exact: true }).waitFor();
      await page.getByLabel('Отправить запрос', { exact: true }).click();
      await page.waitForFunction(() => window.__qa.speechAborts === 2);
      await page.evaluate(() => { window.__qa.holdSpeech = false; window.__speechEvent('result', { results: [{ transcript: 'Запоздалый текст после отправки' }], isFinal: true }); });
      assert.equal(await prompt.inputValue(), '', 'A late transcript cannot refill an already sent draft');

      // Real production rows (not a mocked chat layout) must keep the submitted
      // bubble visible above the composer while the LLM request is pending.
      const userBubble = page.getByTestId('chat-message-user').last();
      await userBubble.waitFor();
      const userBox = await userBubble.boundingBox();
      const promptBox = await prompt.boundingBox();
      assert(userBox && promptBox && userBox.y >= 0 &&
        userBox.y + userBox.height <= promptBox.y, 'Sent question remains visible above the composer');

      // A tap must send immediately without a bubble obscuring the composer.
      // When Send changes to Stop, the old action must not remain visible.
      const stopButton = page.getByLabel('Остановить запрос', { exact: true });
      await stopButton.waitFor();
      assert.equal(await page.getByText('Отправить написанное сообщение выбранной модели.', { exact: true }).count(), 0,
        'No stale Send hint is visible once the action becomes Stop');
      const buttonBox = await stopButton.boundingBox();
      assert(buttonBox && buttonBox.width >= 48 && buttonBox.height >= 48 &&
        buttonBox.x >= 0 && buttonBox.x + buttonBox.width <= width,
        'Stop remains a reachable 48dp button even on narrow screens');
      if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.SCREENSHOT_DIR, `composer-stop-${width}.png`) });

      await page.waitForFunction(() => /Подключаюсь|Думаю|Обрабатываю|Пишу ответ/.test(document.querySelector('[data-testid="nebula-home-status"]')?.textContent || ''));
      await openSettings(); await openLibrary();
      await leaveLibrary();
      assert.equal(await page.getByText('Безопасность', { exact: true }).count(), 0);
      if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.SCREENSHOT_DIR, `settings-overview-${width}.png`) });
      const settingsCanvas = await page.getByTestId('settings-overview').evaluate(el => getComputedStyle(el).backgroundColor);
      if (width === 360) await checkOrbEdges(page.getByTestId('settings-overview'), 1);
      assert.equal(settingsCanvas, 'rgb(7, 13, 32)', 'Working screens use the approved dark theme regardless of OS appearance');
      assert(await page.getByLabel('Модели и подключения', { exact: true }).count());
      const appearance = page.getByLabel('Оформление', { exact: true });
      const motion = page.getByRole('switch', { name: 'Анимация чата', exact: true });
      const background = page.getByRole('switch', { name: 'Движение фона', exact: true });
      assert.equal(await appearance.count(), 1);
      await appearance.click();
      await page.getByTestId('chat-appearance').waitFor();
      await background.waitFor();
      const brightness = page.getByLabel('Яркость подсветки', { exact: true });
      await page.waitForFunction(() => document.querySelector('[aria-label="Яркость подсветки"]')?.getBoundingClientRect().width > 120);
      const sliderBox = await brightness.boundingBox();
      assert(sliderBox && sliderBox.height >= 48);
      await brightness.click({position: {x: 12, y: 24}});
      await page.getByText('10%', {exact: true}).waitFor({timeout:4000});
      await brightness.click({position: {x: Math.round(sliderBox.width * 0.66), y: 24}});
      await page.getByText('70%', {exact: true}).waitFor({timeout:4000});
      if (process.env.SCREENSHOT_DIR) await page.screenshot({path: path.join(process.env.SCREENSHOT_DIR, `appearance-${width}.png`)});
      for (const control of [motion, background, ...await page.getByRole('radio').all()]) {
        const bounds = await control.boundingBox();
        assert(bounds && bounds.height >= 48 && bounds.width >= 48 && bounds.x >= 0 && bounds.x + bounds.width <= width + 1);
      }
      await page.getByRole('radio', { name: 'Волна' }).click();
      assert.equal(await background.count(), 0);
      await motion.click();
      assert.equal(await page.getByRole('radio').count(), 0);
      await page.getByLabel(/Настройки, back/i).click();
      await appearance.click();
      await motion.waitFor();
      assert.equal(await motion.getAttribute('aria-checked'), 'false');
      await motion.click();
      assert.equal(await page.getByRole('radio', { name: 'Волна' }).getAttribute('aria-checked'), 'true');
      await page.getByRole('radio', { name: 'Вместе' }).click();
      await background.waitFor();
      await page.getByLabel(/Настройки, back/i).click();
      // Settings is now an index of real screen-sized actions. A detail is
      // immediately expanded and Back returns to the same index, not the chat.
      await page.getByLabel('Распознавание файлов', { exact: true }).click();
      await page.getByTestId('settings-detail').waitFor();
      const photoProvider = page.getByLabel('Изображения и кадры видео: Anthropic', { exact: true });
      await photoProvider.waitFor();
      await photoProvider.click();
      await page.getByText('Выбор для медиа сохранён.', { exact: true }).waitFor();
      assert.equal(await photoProvider.getAttribute('aria-checked'), 'true', 'The media choice uses one canonical writer');
      assert.equal(await page.getByText('Сохранить выбор для медиа', { exact: true }).count(), 0, 'There is no duplicate Save');
      if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.SCREENSHOT_DIR, `settings-media-${width}.png`) });
      await page.getByLabel(/Настройки, back/i).click();
      await page.getByTestId('settings-overview').waitFor();

      await page.getByLabel('Лимиты и расходы', { exact: true }).click();
      const limitInput = page.getByLabel('Лимит обращений к LLM на сообщение', { exact: true });
      await limitInput.waitFor();
      assert.equal(await limitInput.inputValue(), '5', 'New profiles start with the five-call default');
      await limitInput.fill('0');
      await page.getByLabel('Сохранить лимит обращений к LLM', { exact: true }).click();
      await page.getByText('Укажите целое число обращений к LLM от 1 до 20.', { exact: true }).waitFor();
      await page.setViewportSize({ width, height: 580 });
      await limitInput.fill('6');
      await page.getByLabel('Сохранить лимит обращений к LLM', { exact: true }).click();
      await page.getByText('Лимит сохранён. Он действует для следующих сообщений.', { exact: true }).waitFor();
      // Scroll to the end of the actual detail container, so the user can
      // fully reveal Save above the navigation gesture/three-button inset.
      // scrollIntoViewIfNeeded alone may align it flush with the unsafe bottom.
      await page.getByTestId('settings-detail').evaluate(el => { el.scrollTop = el.scrollHeight; });
      const saveLimitBox = await page.getByLabel('Сохранить лимит обращений к LLM', { exact: true }).boundingBox();
      assert(saveLimitBox && saveLimitBox.y >= 0 && saveLimitBox.y + saveLimitBox.height <= 580 - 24,
        'The detail Save clears the system inset in a reduced viewport');
      if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.SCREENSHOT_DIR, `agent-limit-${width}.png`) });
      await page.setViewportSize({ width, height: 900 });
      await page.getByLabel(/Настройки, back/i).click();
      await page.getByTestId('settings-overview').waitFor();

      await page.getByTestId('settings-overview').getByLabel('Голосовой ввод', { exact: true }).click();
      await page.getByRole('radio', { name: 'Системное распознавание', exact: true }).waitFor();
      await page.getByRole('radio', { name: 'Системное распознавание', exact: true }).click();
      await page.waitForFunction(() => localStorage.getItem('pia.voice.engine.v1') === 'system' &&
        document.querySelector('[role="radio"][aria-label="Системное распознавание"]')?.getAttribute('aria-checked') === 'true');
      assert.equal(await page.getByRole('radio', { name: 'Whisper на телефоне', exact: true }).isDisabled(), true);
      assert.equal(await page.getByText('Голос без интернета', { exact: true }).count(), 0, 'Whisper settings are hidden for system mode');
      if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.SCREENSHOT_DIR, `voice-settings-${width}.png`) });
      await page.getByLabel(/Настройки, back/i).click();
      await page.getByTestId('settings-overview').waitFor();

      await returnToChat();
      await page.getByLabel('Остановить запрос', { exact: true }).waitFor();
      assert.equal(replyNumber, 1, 'Changing screens must not restart the request');
      // Stages are shown to the person; agent-loop counters stay out of the UI.
      await page.waitForFunction(() => {
        const text = (document.querySelector('[data-testid="nebula-home-status"]')?.textContent || '').trim();
        // Any real stage is fine; the invariant is that a stage is shown and no
        // agent-loop counter leaks into it.
        return text.length > 0 && text !== 'Готов' && text !== 'Ошибка' && !text.includes('(');
      });
      releaseReply();
      await page.getByText('Ответ 1', { exact: true }).waitFor();
      const answerBubble = await page.getByTestId('chat-message-assistant').last().boundingBox();
      const sentBubble = await page.getByTestId('chat-message-user').last().boundingBox();
      assert(answerBubble && sentBubble && answerBubble.y >= sentBubble.y + sentBubble.height,
        'Assistant reply starts directly after the user turn');
      await page.reload();
      await page.getByText('Ответ 1', { exact: true }).waitFor();
      await openSettings();
      await page.getByLabel('Распознавание файлов', { exact: true }).click();
      await page.getByLabel('Изображения и кадры видео: Anthropic', { exact: true }).waitFor();
      assert.equal(await page.getByLabel('Изображения и кадры видео: Anthropic', { exact: true }).getAttribute('aria-checked'), 'true',
        'Media selection persists after app reload');
      await page.getByLabel(/Настройки, back/i).click();
      await page.getByTestId('settings-overview').waitFor();
      await page.getByLabel('Лимиты и расходы', { exact: true }).click();
      assert.equal(await page.getByLabel('Лимит обращений к LLM на сообщение', { exact: true }).inputValue(), '6',
        'The chosen limit survives a full app reload');
      await page.getByLabel('Увеличить лимит обращений к LLM', { exact: true }).click();
      await page.getByLabel('Сохранить лимит обращений к LLM', { exact: true }).click();
      await page.getByText('Лимит сохранён. Он действует для следующих сообщений.', { exact: true }).waitFor();
      await page.getByLabel(/Настройки, back/i).click();
      await page.getByTestId('settings-overview').waitFor();
      await page.getByTestId('settings-overview').getByLabel('Голосовой ввод', { exact: true }).click();
      await page.getByRole('radio', { name: 'Системное распознавание', exact: true }).waitFor();
      assert.equal(await page.getByRole('radio', { name: 'Системное распознавание', exact: true }).getAttribute('aria-checked'), 'true',
        'Selected engine survives full application reload');
      await page.getByLabel(/Настройки, back/i).click();
      await page.getByTestId('settings-overview').waitFor();
      await returnToChat();
      const newChat=page.getByLabel('Новый диалог', {exact:true});
      assert(await newChat.isEnabled());
      await newChat.hover();
      await page.mouse.down();
      try {
        await page.getByText('Начать пустой диалог. Предыдущие диалоги останутся в истории.', {exact:true}).waitFor();
      } finally { await page.mouse.up(); }
      await newChat.click();
      assert(await newChat.isDisabled());
      await page.getByLabel('История диалогов', {exact:true}).click();
      const addChat=page.getByLabel('Создать новый диалог', {exact:true});
      await addChat.waitFor();
      assert(await addChat.isDisabled());
      assert.equal(await page.getByLabel('Открыть диалог Новый диалог', {exact:true}).count(),0);
      await page.getByLabel('Закрыть панель Мои диалоги', {exact:true}).click();
      await addChat.waitFor({state:'hidden'});
      assert.equal(await page.getByLabel('Сообщение ассистенту', { exact: true }).inputValue(), '', 'New-chat action opens an empty usable conversation');
      await page.getByLabel('Сообщение ассистенту', { exact: true }).fill('Второй вопрос');
      await page.getByLabel('Отправить запрос', { exact: true }).click();
      await page.waitForFunction(() => /Подключаюсь|Думаю|Обрабатываю|Пишу ответ/.test(document.querySelector('[data-testid="nebula-home-status"]')?.textContent || ''));
      const beforeHistory = await page.evaluate(() => window.__qa.modalShows || 0);
      await page.getByLabel('История диалогов', { exact: true }).click();
      await page.getByLabel('Поиск диалогов', { exact: true }).waitFor();
      await page.clock.runFor(350);
      assert.equal(await page.evaluate(() => window.__qa.modalShows), beforeHistory + 1, 'History Dialog must remain mounted after Android blur');
      assert.equal(await page.getByText('PersAI · Защищено', { exact: true }).count(), 0);
      await page.getByLabel('Открыть диалог Купить молоко и хлеб', { exact: true }).click();
      await page.getByLabel('Поиск диалогов', { exact: true }).waitFor({ state: 'hidden' });
      await page.getByText('Ответ 1', { exact: true }).waitFor();
      releaseReply();
      await page.getByLabel('История диалогов', { exact: true }).click();
      await page.getByLabel('Открыть диалог Второй вопрос', { exact: true }).click();
      await page.getByLabel('Поиск диалогов', { exact: true }).waitFor({ state: 'hidden' });
      await page.getByTestId('chat-message-list').getByText('Ответ 2', { exact: true }).waitFor();
      await openSettings(); await openLibrary();
      // Search and recent notes come first. The same tools remain in one menu.
      await page.getByLabel('Поиск по заметкам', {exact:true}).waitFor();
      const tools = ['Открыть архив','Открыть корзину','Все разделы'];
      for (const label of tools) assert.equal(await page.getByLabel(label,{exact:true}).count(),0);
      if (process.env.SCREENSHOT_DIR) await page.screenshot({animations:'disabled',
        path:path.join(process.env.SCREENSHOT_DIR,`memory-home-${width}.png`)});
      // List/grid is a labelled real button only when two columns can actually fit.
      if (width >= 350) {
        const viewSwitch = page.getByLabel('Показать списком', { exact: true });
        await viewSwitch.waitFor();
        assert.equal(await viewSwitch.getByText('Список', { exact: true }).count(), 1);
        await viewSwitch.click();
        await page.waitForFunction(() => Object.entries(localStorage).some(([key, value]) =>
          key.startsWith('persai.memory-library-view.v1.') && value === 'list'));
        const gridSwitch = page.getByLabel('Показать плитками', { exact: true });
        await gridSwitch.waitFor();
        assert.equal(await gridSwitch.getByText('Плитки', { exact: true }).count(), 1);
        await gridSwitch.click();
        await page.waitForFunction(() => Object.entries(localStorage).some(([key, value]) =>
          key.startsWith('persai.memory-library-view.v1.') && value === 'grid'));
      } else {
        assert.equal(await page.getByLabel('Показать списком', { exact: true }).count(), 0);
      }
      await page.getByLabel('Меню памяти', {exact:true}).click();
      await page.getByLabel('Все разделы',{exact:true}).waitFor();
      for (const label of tools) {
        const action = page.getByLabel(label, {exact:true});
        await action.click({ trial:true }); // wait for the sheet animation and hit testing
        const bounds = await action.boundingBox();
        assert(bounds && bounds.height >= 48 && bounds.width >= 48, 'Accessible menu action '+label);
      }
      if (process.env.SCREENSHOT_DIR) await page.screenshot({animations:'disabled',
        path:path.join(process.env.SCREENSHOT_DIR,`memory-tools-${width}.png`)});
      await page.getByLabel('Все разделы', { exact: true }).click();

      const beforeSection = await page.evaluate(() => window.__qa.modalShows || 0);
      await page.getByLabel('Новый раздел памяти', { exact: true }).click();
      await page.getByLabel('Название раздела памяти', { exact: true }).fill('Рецепты');
      await page.clock.runFor(350);
      assert.equal(await page.evaluate(() => window.__qa.modalShows), beforeSection + 1, 'Section Dialog must not oscillate on focus loss');
      await page.setViewportSize({ width, height: 470 }); await page.evaluate(() => window.__insets(48));
      await page.waitForFunction(() => document.querySelector('[aria-label="Создать раздел"]').getBoundingClientRect().bottom <= innerHeight - 48);
      const createBox = await page.getByLabel('Создать раздел', { exact: true }).boundingBox();
      assert(createBox.y + createBox.height <= 470 - 48, 'Section action clears a three-button system bar in a reduced viewport');
      if (process.env.SCREENSHOT_DIR) {
        fs.mkdirSync(process.env.SCREENSHOT_DIR, { recursive: true });
        await page.screenshot({ path: path.join(process.env.SCREENSHOT_DIR, `section-${width}.png`) });
      }
      await page.getByLabel('Создать раздел', { exact: true }).click();
      await page.getByRole('heading', { name: 'Рецепты', exact: true }).waitFor();
      await page.setViewportSize({ width, height: 900 }); await page.evaluate(() => window.__insets(24));
      await page.getByLabel('Добавить в память', { exact: true }).click();
      await page.getByLabel('Текст или голос', { exact: true }).click();
      assert.equal(await page.getByLabel('Сохранить запись', { exact: true }).isDisabled(), true, 'Empty drafts cannot save');
      assert.equal(await page.getByLabel('Изменить заметку с ИИ', { exact: true }).isDisabled(), true, 'Empty drafts cannot request an edit');
      await page.getByLabel('Заголовок заметки', { exact: true }).fill('Индейка');
      await page.getByLabel('Текст заметки', { exact: true }).fill('Чеснок и паприка');
      // On a short keyboard-sized viewport the Save action stays outside the scrolling form.
      await page.setViewportSize({ width, height: 470 }); await page.evaluate(() => window.__insets(48));
      await page.waitForFunction(() => document.querySelector('[aria-label="Сохранить запись"]').getBoundingClientRect().bottom <= innerHeight - 48);
      const saveBox = await page.getByTestId('note-save-button').boundingBox();
      assert(saveBox && saveBox.y + saveBox.height <= 470 - 48, 'Note Save clears the 48px system bar on the short viewport');
      await page.setViewportSize({ width, height: 900 }); await page.evaluate(() => window.__insets(24));
      await page.getByLabel('Сохранить запись', { exact: true }).click();
      await page.getByLabel('Открыть заметку Индейка', { exact: true }).waitFor();
      if (width >= 350) {
        const tile = page.getByLabel('Открыть заметку Индейка', { exact: true });
        const media = tile.getByTestId('memory-grid-media-slot');
        const box = await media.boundingBox();
        assert(box && Math.abs(box.height - 108) <= 1, 'Text and image tiles reserve the same 108dp preview footprint');
        const actions = page.getByLabel('Действия с заметкой Индейка', { exact: true });
        const actionBox = await actions.boundingBox();
        assert(actionBox && actionBox.width >= 48 && actionBox.height >= 48,
          'Tile overflow has its own reachable 48dp touch target');
        if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.SCREENSHOT_DIR, `memory-tile-${width}.png`) });
      }
      await page.getByLabel('Открыть заметку Индейка', { exact: true }).click();
      assert.equal(await page.getByLabel('Текст заметки', { exact: true }).count(), 0, 'Opening a saved note shows reading, not a form');
      // Reader actions belong above the body/attachments, not below a long document.
      const quickActions = page.getByTestId('note-edit-action');
      await quickActions.waitFor();
      assert.equal(await page.getByLabel('Редактировать запись', { exact: true }).count(), 1, 'Reader has one Edit action');
      assert.equal(await page.getByLabel('Изменить заметку с ИИ', { exact: true }).count(), 1, 'Reader has one AI edit action');
      const editAction=page.getByLabel('Изменить заметку с ИИ', { exact: true });
      const editBorder=await editAction.evaluate(el=>parseFloat(getComputedStyle(el).borderTopWidth));
      assert(editBorder >= 1, 'AI edit must be a visible bordered action, not plain text');
      await page.setViewportSize({ width, height: 470 }); await page.evaluate(() => window.__insets(48));
      const quickBox = await quickActions.boundingBox();
      assert(quickBox && quickBox.y >= 0 && quickBox.y + quickBox.height <= 470 - 48,
        'Reader actions are visible before scrolling even on a short screen');
      await page.setViewportSize({ width, height: 900 }); await page.evaluate(() => window.__insets(24));
      await page.clock.runFor(500);
      if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.SCREENSHOT_DIR, `note-reading-${width}.png`) });
      await page.getByLabel('Добавить файлы к заметке', { exact: true }).click();
      await page.clock.runFor(100);
      await page.getByLabel('Сохранить новые вложения', { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('qa.notes')).find(n => n.title === 'Индейка').payload.source_file), undefined, 'Picking does not persist');
      await page.getByLabel('Отменить добавление файлов', { exact: true }).click();
      await page.evaluate(() => {window.__pickPdf = true;});
      await page.getByLabel('Добавить файлы к заметке', { exact: true }).click();
      await page.clock.runFor(100);
      await page.getByLabel('Сохранить новые вложения', { exact: true }).waitFor();
      if (process.env.SCREENSHOT_DIR) await page.screenshot({ animations: "disabled", path: path.join(process.env.SCREENSHOT_DIR, `append-files-${width}.png`) });
      await page.getByLabel('Сохранить новые вложения', { exact: true }).click();
      await page.getByText('Вложения · 1', { exact: true }).waitFor();
      await page.getByLabel('Распознать заново recipe.pdf', {exact:true}).scrollIntoViewIfNeeded();
      await page.getByLabel('Открыть PDF recipe.pdf', {exact:true}).waitFor();
      await captureAction('pdf-actions', 'Распознать заново recipe.pdf');
      assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('qa.notes')).find(n => n.title === 'Индейка').payload.body), 'Чеснок и паприка', 'Appending preserves note text');
      await page.getByLabel('Изменить заметку с ИИ', { exact: true }).click();
      await page.getByLabel('Команда для редактирования заметки', { exact: true }).click();
      await page.getByLabel('Команда для редактирования заметки', { exact: true }).fill('Добавь перец');
      await page.getByLabel('Запросить правку ИИ', { exact: true }).click();
      await page.getByTestId('note-ai-preview').waitFor();
      if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.SCREENSHOT_DIR, `note-ai-${width}.png`) });
      assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('qa.notes')).find(n => n.title === 'Индейка').payload.body), 'Чеснок и паприка', 'LLM preview never persists itself');
      await page.getByText('Сравнить с исходным', { exact: true }).click();
      assert.equal(await page.getByTestId('note-ai-preview').innerText(), 'Чеснок и паприка');
      await page.getByLabel('Применить правку ИИ', { exact: true }).click();
      assert.equal(await page.getByLabel('Текст заметки', { exact: true }).inputValue(), 'Чеснок, паприка и перец');
      await page.getByLabel('Вернуть текст до правки ИИ', { exact: true }).click();
      assert.equal(await page.getByLabel('Текст заметки', { exact: true }).inputValue(), 'Чеснок и паприка');
      await page.getByLabel('Текст заметки', { exact: true }).fill('Чеснок, паприка и перец');
      // Schema v3: advanced fields are accessible without crowding the text editor.
      assert.equal(await page.getByLabel('Тип записи: Факт', { exact: true }).count(), 0, 'Metadata starts collapsed');
      await page.getByLabel('Дополнительно', { exact: true }).click();
      assert.equal(await page.getByLabel('Дополнительно', { exact: true }).getAttribute('aria-expanded'), 'true');
      await page.getByLabel('Тип записи: Факт', { exact: true }).click();
      await page.getByLabel('Другие имена и прозвища', { exact: true }).fill('Индюшка, индюк');
      // Assert the field using its accessible locator. The real persistence
      // contract is checked after reopening; polling the transient DOM input
      // here caused intermittent 30-second timeouts on wider viewports.
      assert.equal(await page.getByLabel('Другие имена и прозвища', { exact: true }).inputValue(), 'Индюшка, индюк');
      await page.getByLabel('Сохранить запись', { exact: true }).click();
      await page.getByLabel('Открыть заметку Индейка', { exact: true }).click();
      await page.getByLabel('Редактировать запись', { exact: true }).click();
      await page.getByLabel('Дополнительно', { exact: true }).click();
      // Aliases arrive asynchronously after opening a note. Poll through the
      // accessible Playwright locator, which works for RN Web input AND
      // textarea; the old raw CSS selector was browser-implementation-specific.
      // This still fails if the persisted alias is actually missing.
      const aliasInput = page.getByLabel('Другие имена и прозвища', { exact: true });
      let persistedAliases = '';
      for (let attempt = 0; attempt < 50; attempt++) {
        persistedAliases = await aliasInput.inputValue();
        if (persistedAliases === 'Индюшка, индюк') break;
        await page.waitForTimeout(100);
      }
      assert.equal(persistedAliases, 'Индюшка, индюк', 'Aliases persist after save and reopen');
      assert.equal(await page.getByLabel('Тип записи: Факт', { exact: true }).getAttribute('aria-selected'), 'true', 'The chosen record type is kept');
      await page.getByLabel('История, события и связи', { exact: true }).click();
      // Text, type and names now share one revision (the former sequential Save added two).
      await page.getByText('История изменений · версия 3', { exact: true }).waitFor();
      // Rejecting an unsaved edit must return to the list without overwriting the saved record.
      await page.getByLabel('Текст заметки', { exact: true }).fill('Черновик — НЕ СОХРАНЯТЬ');
      await page.getByLabel(/Память, back/i).click();
      await page.getByLabel('Продолжить редактирование', { exact: true }).click();
      assert.equal(await page.getByLabel('Текст заметки', { exact: true }).inputValue(),
        'Черновик — НЕ СОХРАНЯТЬ', 'Cancelling the Nebula exit confirmation keeps the draft');
      await page.getByLabel(/Память, back/i).click();
      await page.getByLabel('Выйти без сохранения', { exact: true }).click();
      await page.getByLabel('Открыть заметку Индейка', { exact: true }).waitFor();
      await page.getByLabel('Открыть заметку Индейка', { exact: true }).click();
      await page.getByLabel('Редактировать запись', { exact: true }).click();
      assert.equal(await page.getByLabel('Текст заметки', { exact: true }).inputValue(), 'Чеснок, паприка и перец');
      await page.getByLabel('Архивировать запись', { exact: true }).click();
      assert.equal(await page.getByLabel('Открыть заметку Индейка', { exact: true }).count(), 0);
      // This note belongs to the «Рецепты» collection. Return to the root first:
      // archive/trash are global sections, not unrelated actions of that collection.
      await page.getByLabel('Ко всем записям', { exact: true }).click();
      await page.getByLabel('Меню памяти', {exact:true}).click();
      await page.getByLabel('Открыть архив', { exact: true }).click();
      await page.getByLabel('Открыть заметку Индейка', { exact: true }).click();
      await page.getByLabel('Редактировать запись', { exact: true }).click();
      await page.getByLabel('Вернуть запись из архива', { exact: true }).click();
      await page.getByLabel('Ко всем записям', { exact: true }).click();
      await page.getByLabel('Открыть заметку Индейка', { exact: true }).waitFor();
      await page.getByLabel('Поиск по заметкам', { exact: true }).fill('НичегоПодобного');
      await page.clock.runFor(300);
      await page.getByText('Ничего не найдено', { exact: true }).waitFor();
      // Search belongs to its field and never requires the global memory menu.
      await page.getByLabel('Очистить поиск по памяти', { exact: true }).click();
      await page.clock.runFor(500);
      assert.equal(await page.getByLabel('Поиск по заметкам', { exact: true }).inputValue(), '', 'Clearing search returns to all records');
      await page.getByLabel('Открыть заметку Индейка', { exact: true }).waitFor();
      // Same viewer as the chat's source link. One whole record requires a
      // separate confirmation. Cancel must not even bump its revision.
      const currentNote = () => page.evaluate(() => JSON.parse(localStorage.getItem('qa.notes')).find(n => n.title === 'Индейка'));
      const beforeTrash = await currentNote();
      await page.getByLabel('Открыть заметку Индейка', { exact: true }).click();
      const offerTrash = async () => {
        await page.getByLabel('Меню записи', { exact: true }).click();
        await page.getByLabel('Убрать открытую запись в корзину', { exact: true }).click();
        await page.getByText('Убрать запись в корзину?', { exact: true }).waitFor();
      };
      await offerTrash();
      await page.getByLabel('Оставить запись', { exact: true }).click();
      assert.deepEqual(await currentNote(), beforeTrash);
      await offerTrash();
      if (process.env.SCREENSHOT_DIR) await page.screenshot({path:path.join(process.env.SCREENSHOT_DIR, `note-trash-${width}.png`)});
      await page.getByLabel('Переместить 1 запись в корзину', { exact: true }).click();
      await page.getByLabel('Восстановить запись из корзины', { exact: true }).waitFor();
      assert.equal((await currentNote()).record_status, 'trashed');
      assert.equal(await page.getByLabel('Меню записи', { exact: true }).count(), 0);
      await page.getByLabel('Восстановить запись из корзины', { exact: true }).click();
      await page.getByLabel('Открыть заметку Индейка', { exact: true }).waitFor();
      const restored = await currentNote();
      assert.deepEqual(restored.payload, beforeTrash.payload);
      assert.equal(restored.record_version, beforeTrash.record_version + 2);
      assert.equal(restored.record_status, beforeTrash.record_status);
      // Backup has one canonical entry in Settings → Data.
      await leaveLibrary();
      await page.getByRole('button', { name: 'Резервное копирование и восстановление', exact: true }).click();
      await page.getByLabel('Создать новый код восстановления', { exact: true }).waitFor();
      await page.getByLabel('Код восстановления для импорта', { exact: true }).fill('Z'.repeat(64));
      assert.equal(await page.getByLabel('Восстановить зашифрованную копию', { exact: true }).isDisabled(), true, 'A non-hex code cannot open restore');
      await page.getByLabel('Код восстановления для импорта', { exact: true }).fill('A'.repeat(64));
      assert.equal(await page.getByLabel('Восстановить зашифрованную копию', { exact: true }).isDisabled(), false, 'Valid uppercase code is normalized');
      await page.getByLabel('Код восстановления для импорта', { exact: true }).fill('');
      await page.clock.runFor(500);
      if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.SCREENSHOT_DIR, `memory-backup-${width}.png`) });
      await page.getByLabel(/Настройки, back/i).click();
      await openLibrary();
      await page.getByLabel('Добавить в память', { exact: true }).click();
      const authenticationCount = await page.evaluate(() => window.__qa.auth);
      await page.getByLabel('Файл', { exact: true }).click();
      await page.getByText('note.txt', { exact: true }).waitFor();
      // Visible selected privacy cards: a change of classification never uploads
      // a file or silently grants provider access.
      const personal = page.getByRole('radio', { name: 'Личные — только на телефоне', exact: true });
      const ordinary = page.getByRole('radio', { name: 'Обычные — доступны агенту и разбору у провайдера', exact: true });
      assert.equal(await ordinary.getAttribute('aria-checked'), 'true', 'Standard is selected initially');
      await personal.click();
      assert.equal(await personal.getAttribute('aria-checked'), 'true', 'Personal selection is explicit');
      assert.equal(await ordinary.getAttribute('aria-checked'), 'false');
      await ordinary.click();
      assert.equal(await ordinary.getAttribute('aria-checked'), 'true', 'Returning to standard remains explicit');
      assert.equal(await page.evaluate(() => window.__qa.auth), authenticationCount, 'A short file-picker switch must not ask for biometrics');
      assert.equal(await page.getByLabel('Извлечь сведения из файла', { exact: true }).count(), 0, 'Recognition is optional and collapsed');
      assert.equal(await page.getByLabel('Название импортируемой заметки', { exact: true }).count(), 0, 'Metadata is collapsed');
      for (const bottom of [0, 24, 48]) {
        await page.evaluate(value => window.__insets(value), bottom);
        await page.setViewportSize({ width, height: 470 });
        // A native inset / viewport change is committed by React on the next
        // layout frame. Do not measure the stale previous frame: await the
        // required safe-area geometry, then assert the SAME visibility rule.
        await page.waitForFunction((safeBottom) => {
          const save = document.querySelector('[aria-label="Сохранить сведения в память"]');
          const bounds = save?.getBoundingClientRect();
          return bounds && bounds.y >= 0 && bounds.bottom <= innerHeight - safeBottom + 1;
        }, bottom, { timeout: 5000 });
        const save = await page.getByLabel('Сохранить сведения в память', { exact: true }).boundingBox();
        assert(save && save.y >= 0 && save.y + save.height <= 470 - bottom + 1, 'Import save remains above system bars in a reduced viewport');
      }
      await page.evaluate(() => window.__insets(24));
      await page.setViewportSize({ width, height: 900 });
      if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.SCREENSHOT_DIR, `import-compact-${width}.png`) });
      await page.getByLabel('Распознавание', { exact: true }).click();
      await page.getByLabel('Извлечь сведения из файла', { exact: true }).click();
      await page.waitForFunction(() => document.querySelector('[aria-label="Распознанное содержимое файла"]').value.includes('индейка'));
      const resultBox = await page.getByLabel('Распознанное содержимое файла', { exact: true }).boundingBox();
      assert(resultBox && resultBox.height <= 190, 'Recognized text field must not expand the import form without bound');
      await page.getByLabel('Распознанное содержимое файла', { exact: true }).fill('Исправлено вручную');
      await page.getByLabel('Распознать заново', { exact: true }).click();
      await page.getByLabel('Применить новый', { exact: true }).waitFor();
      assert.equal(await page.getByLabel('Распознанное содержимое файла', { exact: true }).inputValue(), 'Исправлено вручную');
      await page.getByLabel('Оставить текущий', { exact: true }).click();
      assert.equal(await page.getByLabel('Распознанное содержимое файла', { exact: true }).inputValue(), 'Исправлено вручную');
      await page.getByLabel('Распознать заново', { exact: true }).click();
      await page.getByLabel('Применить новый', { exact: true }).waitFor();
      await page.clock.runFor(600);
      await captureAction('import-replace-confirm', 'Применить новый');
      const replaceBox = await page.getByLabel('Применить новый', { exact: true }).boundingBox();
      assert(replaceBox && replaceBox.height >= 48 && replaceBox.x >= 0 && replaceBox.x + replaceBox.width <= width,
        'Import destructive confirmation has a real reachable 48dp Nebula button');
      await page.getByLabel('Применить новый', { exact: true }).click();
      await page.waitForFunction(() => document.querySelector('[aria-label="Распознанное содержимое файла"]').value.includes('индейка'));
      await page.getByLabel('Сохранить сведения в память', { exact: true }).click();
      await page.getByLabel(/Открыть заметку Рецепт: индейка/).waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `Overflow at ${width}px`);
      if (process.env.SCREENSHOT_DIR) {
        fs.mkdirSync(process.env.SCREENSHOT_DIR, { recursive: true });
        await page.screenshot({ path: path.join(process.env.SCREENSHOT_DIR, `memory-${width}.png`) });
      }
      await page.getByLabel('Действия с заметкой Индейка', { exact: true }).click();
      await page.getByText('В архив', { exact: true }).waitFor();
      const archiveAction = page.getByRole('button', { name: 'В архив', exact: true });
      const archiveBox = await archiveAction.boundingBox();
      assert(archiveBox && archiveBox.height >= 48 && archiveBox.width >= 48,
        'Card action is a full-size labelled Nebula button, not a plain text row');
      assert.equal(await page.getByTestId('memory-selection-toolbar').count(), 0, 'Single-note menu does not select');
      await page.getByLabel('Закрыть панель Действия с записью', { exact: true }).click();
      await page.getByLabel('Выбрать записи', { exact: true }).click();
      assert.equal(await page.getByLabel('Действия с выбранными записями', { exact: true }).isDisabled(), true);
      await page.getByLabel('Выбрать заметку Индейка', { exact: true }).click();
      await page.getByLabel('Действия с выбранными записями', { exact: true }).click();
      await page.getByRole('button', { name: 'Редактировать', exact: true }).waitFor();
      assert.equal(await page.getByText('Объединить записи', { exact: true }).count(), 0, 'One record cannot be merged');
      await page.clock.runFor(500);
      if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.SCREENSHOT_DIR, `selection-menu-${width}.png`), animations: "disabled" });
      await page.getByText('В корзину', { exact: true }).click();
      await page.getByLabel('Подтвердить перемещение в корзину', { exact: true }).waitFor();
      const dangerous = await page.getByLabel('Подтвердить перемещение в корзину', { exact: true }).boundingBox();
      assert(dangerous && dangerous.height >= 48, 'Destructive confirmation uses a full-size named button');
      assert.equal(await page.getByLabel('Закрыть панель Действия с записью', { exact: true }).count(), 0, 'Confirmation replaces actions without stacking another modal');
      await page.getByLabel('Закрыть панель В корзину?', { exact: true }).click();
      await page.getByText('Выбрано: 1', { exact: true }).waitFor();
      const selectedActionBox = await page.getByRole('button', { name: 'Редактировать', exact: true }).boundingBox();
      assert(selectedActionBox && selectedActionBox.y >= 0 && selectedActionBox.y + selectedActionBox.height <= 876, 'Selection actions are inside the visible screen');
      await page.getByLabel('Закрыть панель Действия с записью', { exact: true }).click();
      await page.getByLabel('Отменить выбор записей', { exact: true }).click();
      await page.getByLabel('Действия с заметкой Индейка', { exact: true }).click();
      await page.getByText('Выбрать несколько', { exact: true }).click();
      await page.getByLabel('Выбрать заметку Индейка', { exact: true }).click();
      assert.equal(await page.getByTestId('memory-selection-toolbar').count(), 0, 'Last deselection exits');
      assert.equal(await page.getByText('Выбрать все', { exact: true }).count(), 0);
      // UI-3/6: check the actual merge preview on every phone/tablet width.
      // A reversible DRY preview must have the correct primary row, show
      // consequences, and never commit before explicit confirmation.
      await page.getByLabel('Выбрать записи', { exact: true }).click();
      await page.getByLabel('Выбрать заметку Индейка', { exact: true }).click();
      await page.getByLabel(/Выбрать заметку Рецепт: индейка/).click();
      await page.getByLabel('Действия с выбранными записями', { exact: true }).click();
      await page.getByText('Объединить записи', { exact: true }).click();
      await page.getByText('Основная · Индейка', { exact: true }).waitFor();
      await page.getByText(/Будет объединена · Рецепт: индейка/).waitFor();
      assert.equal(await page.getByText(/получит тексты и вложения остальных/i).count(), 1,
        'Merge preview states the effect on source attachments without changing notes');
      if (process.env.SCREENSHOT_DIR) {
        await page.screenshot({animations:'disabled',
          path:path.join(process.env.SCREENSHOT_DIR,`merge-preview-${width}.png`)});
      }
      const confirmMerge = page.getByLabel('Подтвердить объединение', { exact:true });
      const cancelMerge = page.getByLabel('Отмена', { exact:true });
      const initialConfirmBox = await confirmMerge.boundingBox();
      const initialCancelBox = await cancelMerge.boundingBox();
      assert(initialConfirmBox && initialCancelBox &&
        initialConfirmBox.y >= 0 && initialConfirmBox.y + initialConfirmBox.height <= 900 &&
        initialCancelBox.y >= 0 && initialCancelBox.y + initialCancelBox.height <= 900,
        'Merge Confirm and Cancel are BOTH visible without scrolling at the narrowest width');
      await confirmMerge.click({trial:true});
      const mergeBox = await confirmMerge.boundingBox();
      assert(mergeBox && mergeBox.width >= 48 && mergeBox.x >= 0 && mergeBox.x + mergeBox.width <= width,
        'Merge confirmation is a framed reachable button on narrow screens');
      await page.getByLabel('Проверить полный текст', {exact:true}).click();
      await page.getByLabel('Свернуть предпросмотр', {exact:true}).waitFor();
      await page.getByLabel('Свернуть предпросмотр', {exact:true}).click();
      await cancelMerge.click();
      await page.getByLabel('Отменить выбор записей', { exact:true }).click();
      // Contextual restore is available immediately in the opened trashed note.
      // Reuse the existing version-checked writer, not a parallel delete/restore path.
      await page.getByLabel('Действия с заметкой Индейка', { exact: true }).click();
      await page.getByText('В корзину', { exact: true }).click();
      await page.getByLabel('Подтвердить перемещение в корзину', { exact: true }).click();
      await page.getByLabel('Меню памяти', {exact:true}).click();
      await page.getByLabel('Открыть корзину', { exact: true }).click();
      // The global command is contextual; the count covers the whole trash,
      // while the two-step confirmation must never purge without the final tap.
      await page.getByLabel('Очистить всю корзину', { exact: true }).waitFor();
      if (width < 560) {
        const counterBox = await page.getByTestId('trash-total-counter').boundingBox();
        const buttonBox = await page.getByLabel('Очистить всю корзину', { exact: true }).boundingBox();
        assert(buttonBox && buttonBox.height >= 22 && buttonBox.height <= 30,
          'Trash clear shows a half-height visual action; final irreversible confirmation stays full-size');
        assert(counterBox && buttonBox && buttonBox.y >= counterBox.y + counterBox.height - 1,
          'The full-trash button is below the readable count on a narrow screen');
        assert(buttonBox.x >= 0 && buttonBox.x + buttonBox.width <= width,
          'The full-trash action stays inside the viewport');
      }
      await page.getByLabel('Очистить всю корзину', { exact: true }).click();
      const trashChoice = page.getByLabel('Только корзина', { exact: true });
      await trashChoice.waitFor();
      assert.equal(await trashChoice.getAttribute('aria-checked'), 'true', 'The trash opens with only the trash selected');
      assert.equal(await page.getByLabel('Диалоги', { exact: true }).getAttribute('aria-checked'), 'false');
      assert.equal(await page.getByTestId('cleanup-settings').getAttribute('aria-checked'), 'false');
      await page.waitForTimeout(450);
      if (process.env.SCREENSHOT_DIR) await page.screenshot({
        path: path.join(process.env.SCREENSHOT_DIR, `cleanup-choice-${width}.png`),
      });
      await page.getByLabel('Продолжить к подтверждению очистки', { exact: true }).click();
      const wait = page.getByLabel(/^Удалить через \d…$/);
      await wait.waitFor();
      assert.equal(await wait.getAttribute('aria-disabled'), 'true', 'Deletion stays disabled during the countdown');
      assert.equal(await page.getByLabel('Удалить', { exact: true }).count(), 0);
      await page.waitForTimeout(450);
      if (process.env.SCREENSHOT_DIR) await page.screenshot({
        path: path.join(process.env.SCREENSHOT_DIR, `cleanup-confirm-${width}.png`),
      });
      await page.getByLabel('Отмена', { exact: true }).click();
      await page.getByLabel('Закрыть панель Очистить данные', { exact: true }).click();
      await page.getByLabel('Открыть заметку Индейка', { exact: true }).click();
      await page.getByLabel('Восстановить запись из корзины', { exact: true }).waitFor();
      assert.equal(await page.getByLabel('Редактировать запись', { exact: true }).count(), 0,
        'Trashed note shows Restore, not an edit action');
      await page.getByLabel('Восстановить запись из корзины', { exact: true }).click();
      await page.getByLabel('Ко всем записям', { exact: true }).click();
      await page.getByLabel('Открыть заметку Индейка', { exact: true }).waitFor();
      // Narrow available height approximates the resized viewport, while the
      // native IME and gesture/three-button navigation still need phone QA.
      await leaveLibrary(); await returnToChat();
      await page.setViewportSize({ width, height: 470 });
      await page.getByLabel('Сообщение ассистенту', { exact: true }).fill('Черновик');
      const clearBox = await page.getByLabel('Очистить сообщение', { exact: true }).boundingBox();
      assert(clearBox.x >= 0 && clearBox.x + clearBox.width <= width && clearBox.y + clearBox.height <= 470 - 24, 'Clear remains reachable with the keyboard viewport');
      const sendBox = await page.getByLabel('Отправить запрос', { exact: true }).boundingBox();
      assert(sendBox.y + sendBox.height <= 470 - 24, 'Composer leaves space for the system bottom inset');
      await page.getByLabel('История диалогов', { exact: true }).click();
      await page.getByLabel('Поиск диалогов', { exact: true }).fill('Второй');
      await page.evaluate(() => window.__insets(48));
      await page.waitForFunction(() => document.querySelector('[aria-label="Открыть диалог Второй вопрос"]').getBoundingClientRect().bottom <= innerHeight - 48);
      const historyBox = await page.getByLabel('Открыть диалог Второй вопрос', { exact: true }).boundingBox();
      assert(historyBox.y + historyBox.height <= 470 - 48, 'History row clears the system bar in a reduced viewport');
      const historyNewAction = page.getByLabel('Создать новый диалог', { exact: true });
      await historyNewAction.scrollIntoViewIfNeeded();
      const historyAction = await historyNewAction.boundingBox();
      const historyActionBorder = await historyNewAction.evaluate(el => parseFloat(getComputedStyle(el).borderTopWidth));
      assert(historyAction && historyAction.height >= 48 && historyActionBorder >= 1 &&
        historyAction.y + historyAction.height <= 470 - 48,
        'The last sheet action is a visible framed Nebula button above system navigation');
      if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.SCREENSHOT_DIR, `history-${width}.png`) });
      await page.getByLabel('Сохранить итог диалога Второй вопрос', {exact:true}).click();
      await page.getByLabel('Создать итог', {exact:true}).waitFor();
      assert.equal(await page.getByLabel('Выбрать весь диалог', {exact:true}).count(), 0);
      await page.setViewportSize({width, height:900});
      await page.getByLabel('Создать итог', {exact:true}).click({trial:true});
      await captureAction('summary', 'Создать итог');
      await page.getByLabel('Отмена', {exact:true}).click();
      await page.getByLabel('Сохранить ответ в заметки', {exact:true}).first().waitFor();
      await page.clock.runFor(600);
      await captureAction('reply-save', 'Сохранить ответ в заметки');
      assert.equal(await page.getByLabel('Закрыть панель Действия с ответом', {exact:true}).count(), 0,
        'Saving one reply does not require a redundant actions sheet');
      await page.getByLabel('История диалогов', {exact:true}).click();
      const exclusion=page.getByLabel('Исключить из ответов в других чатах — Второй вопрос', {exact:true});
      await exclusion.click();
      assert.equal(await exclusion.getAttribute('aria-checked'),'true');
      const exclusionBox=await exclusion.boundingBox();
      assert(exclusionBox && exclusionBox.height>=48 && exclusionBox.x>=0 && exclusionBox.x+exclusionBox.width<=width);
      await page.getByLabel('Открыть диалог Второй вопрос', { exact: true }).click();
      await page.getByLabel('Поиск диалогов', { exact: true }).waitFor({ state: 'hidden' });
      await page.setViewportSize({ width, height: 900 }); await page.evaluate(() => window.__insets(24));
      await page.getByLabel('История диалогов', { exact: true }).click();
      await page.getByLabel('Поиск диалогов', { exact: true }).waitFor();
      await page.evaluate(() => window.__state('background'));
      await page.getByText('PersAI · Защищено', { exact: true }).waitFor();
      assert.equal(await page.getByLabel('Поиск диалогов', { exact: true }).count(), 0, 'Native modal must be removed above the privacy cover');
      assert.equal(await page.getByLabel('Разблокировать приложение', { exact: true }).count(), 0);
      await page.clock.fastForward(30000); await page.evaluate(() => window.__state('active'));
      await page.getByTestId('chat-message-list').getByText('Ответ 2', { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => window.__qa.auth), authenticationCount);
      await page.evaluate(() => window.__state('background'));
      await page.clock.fastForward(5 * 60 * 1000);
      await page.getByLabel('Разблокировать приложение', { exact: true }).waitFor();
      await page.evaluate(() => window.__state('active'));
      await page.getByLabel('Разблокировать приложение', { exact: true }).click();
      await page.getByTestId('chat-message-list').getByText('Ответ 2', { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => window.__qa.auth), authenticationCount + 1);
      await page.getByLabel('Закрыть панель Мои диалоги', { exact: true }).click();
      await page.getByLabel('Поиск диалогов', { exact: true }).waitFor({ state: 'hidden' });
      assert.deepEqual(errors, []);
      if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.SCREENSHOT_DIR, `home-${width}.png`) });
      await page.getByLabel('Сохранить ответ в заметки', {exact:true}).first().click();
      await page.getByText(/Черновик из ответа ИИ/).waitFor();
      await page.getByLabel('Сохранить запись', {exact:true}).waitFor();
      // No write occurs until the user explicitly saves the editable draft.
      console.log(`PASS ${width}px: browser QA, 0/24/48px simulated insets, simulated Android Modal focus events, named actions, persisted chats, work across screens/dialogs, memory CRUD, profiles, picker, five-minute session and reduced viewport`);

      assert.equal(await page.getByLabel(/Выбрать раздел записи|Теги заметки/).count(),0);
      await page.close();
      // Exercise the same entry point without a model first, then connect a
      // scripted Responses provider. No pre-seeded assistant rows or note IDs.
      const entry = await browser.newPage({viewport:{width,height:800},colorScheme:width===390?'dark':'light'});
      currentPage = entry;
      entry.on('pageerror', error => errors.push(error.message));
      entry.setDefaultTimeout(9000);
      const action = label => entry.getByLabel(label,{exact:true});
      const composer = action('Сообщение ассистенту');
      const savedNotes = () => entry.evaluate(() => JSON.parse(localStorage.getItem('qa.notes') || '[]'));
      const examples = [
        {title:'Лён для фестиваля',body:'Купил лён на фестиваль за 840 ₽.',question:'Сколько стоила ткань?',query:'фестиваль'},
        {title:'Птицы у воды',body:'У пруда на рассвете появились цапли.',question:'Кого я видел рано утром?',query:'цапли'},
      ];
      const requests = [];
      const replies = [];
      const webQueries = [];
      await entry.route('https://**/*',async route=>{
        const url = route.request().url();
        requests.push(url);
        if (url === "https://api.tavily.com/search") {
          webQueries.push(route.request().postDataJSON().query);
          await route.fulfill({json:{results:[]}});
          return;
        }
        if (url.endsWith('/chat/completions')) {
          await route.fulfill({json:{choices:[{message:{content:'{"queries":[]}'}}]}});
          return;
        }
        const item = replies.shift();
        if (!item || !url.endsWith('/responses')) {await route.abort();return;}
        const request = route.request().postDataJSON();
        assert.doesNotMatch(JSON.stringify(request), /Дела и проекты|Разделы памяти пользователя/);
        if (item.tool === 'search_local_notes') assert.match(JSON.stringify(request), /сам найди их через search_local_notes/);
        if (item.source) {
          const output=request.input.findLast(i=>i.type==="function_call_output");
          const found=JSON.parse(output.output).notes.find(n=>n.id===item.source);
          assert(found,"Target note reached the scripted provider");
          assert.match(found.linkAs,/^\[\[M[1-9]\d*\]\]$/);
          item.answer+=" "+found.linkAs;
        }
        if (item.dictated) {
          assert.match(JSON.stringify(request), /сразу подготовь запись для подтверждения/);
          assert(JSON.stringify(request.input).includes(item.dictated));
          assert.doesNotMatch(JSON.stringify(request), /input_audio|940 ₽/);
        }
        if (item.native !== undefined)
          assert.equal(request.tools.some(t => t.type === "web_search"), item.native);
        if (item.publicQuery) {
          assert.deepEqual(request.input.slice(1), [{role:'user',content:item.publicQuery}]);
          assert.deepEqual(request.tools.map(tool=>tool.type),['web_search']);
        }
        const output = item.tool
          ? {type:'function_call',name:item.tool,call_id:'step-'+requests.length,arguments:JSON.stringify(item.args)}
          : {type:'message',content:[{type:'output_text',text:item.answer}]};
        await route.fulfill({json:{status:'completed',output:[output]}});
      });
      await entry.goto(`http://127.0.0.1:${server.address().port}`);
      const unsent = 'Только в этом чате. Я ещё пишу…';
      await composer.fill(unsent);
      if (width === 320) {
        await entry.waitForFunction(text => Object.entries(localStorage).some(([key, json]) =>
          key.startsWith("qa.chats.") && JSON.parse(json).some(chat => chat.question === text)), unsent);
        await entry.reload();
        await composer.waitFor();
        assert.equal(await composer.inputValue(),unsent);
        if (process.env.SCREENSHOT_DIR) await entry.screenshot({path:path.join(process.env.SCREENSHOT_DIR,"restored-draft-320.png")});
      }
      await action('Статус помощника: Без модели').waitFor();
      assert(await action('Отправить запрос').isDisabled());
      await action('Подключить модель').click();
      await entry.getByLabel(/Чат, back/i).click();
      // Start without online consent. This page uses synthetic speech events only.
      const mic = entry.getByRole('button',{name:'Голосовой ввод',exact:true});
      const consent = () => entry.evaluate(()=>localStorage.getItem('pia.voice.system-online-consent.v1'));
      if (width===320) await entry.setViewportSize({width,height:355});
      await mic.click();
      const systemSpeech = action('Системное распознавание');
      await systemSpeech.waitFor();
      assert.equal(await consent(),null);
      assert.equal(await systemSpeech.getAttribute('aria-checked'),'false');
      assert.equal(await entry.getByText('Голосовой ввод',{exact:true}).count(),1);
      await captureAction('voice-setup','Системное распознавание',entry);
      await systemSpeech.click();
      await action('Отмена').click();
      assert.equal(await consent(),null);
      await entry.getByLabel(/back/i).click();
      await mic.waitFor();
      assert.equal(await composer.inputValue(),unsent);
      if (width===320) await entry.setViewportSize({width,height:800});
      await mic.click();
      await systemSpeech.click();
      await action('Разрешить онлайн-распознавание').click();
      await entry.waitForFunction(()=>localStorage.getItem('pia.voice.system-online-consent.v1')==='true');
      await entry.getByLabel(/back/i).click();
      await mic.waitFor();
      async function dictate(input, phrase, misheard) {
        await entry.evaluate(()=>{window.__qa.holdSpeech=true;});
        const before = requests.length;
        await mic.click();
        await action('Остановить диктовку').waitFor();
        const result = (transcript,isFinal) => entry.evaluate(({transcript,isFinal})=>
          window.__speechEvent('result',{results:[{transcript}],isFinal}),{transcript,isFinal});
        const interim = misheard || phrase.slice(0,6);
        await result(interim,false);
        await entry.waitForFunction(([field,text])=>field.value===text,[await input.elementHandle(),interim]);
        if (misheard) {
          await captureAction('voice-listening','Остановить диктовку',entry);
          await input.fill(phrase);
          await mic.waitFor();
        }
        await result(misheard || phrase,true);
        await entry.evaluate(()=>window.__speechEvent('end',{}));
        await mic.waitFor();
        assert.equal(await input.inputValue(),phrase);
        assert.equal(requests.length,before,'Dictation never calls the chat model or saves automatically');
      }
      assert.equal(await composer.inputValue(),unsent);
      assert.equal(await entry.getByRole('tab').count(),0);
      assert.equal(await action('Управление памятью').count(),0);
      await action('Открыть настройки').click();
      await captureAction('settings-memory','Управление памятью',entry);
      await action('Управление памятью').click();
      await action('Добавить в память').click();
      await action('Текст или голос').click();
      await action('Заголовок заметки').fill('Без сети');
      await dictate(action('Текст заметки'),'Блокнот цвета индиго');
      assert.equal((await savedNotes()).length,0);
      await action('Выбрать раздел записи').waitFor();
      await entry.getByTestId('note-metadata-toggle').click();
      assert.equal(await action('Теги заметки').count(),0);
      await action('Другие имена и прозвища').fill('Синий блокнот');
      await action('Сохранить запись').click();
      await action('Поиск по заметкам').fill('индиго');
      await action('Открыть заметку Без сети').click();
      await entry.getByTestId('note-read-body').getByText('Блокнот цвета индиго',{exact:true}).waitFor();
      await entry.getByLabel(/Память, back/i).click();
      await action('Вернуться в настройки').click();
      await entry.getByLabel(/Чат, back/i).click();
      assert.equal(await composer.inputValue(),unsent);
      assert.deepEqual(requests,[]);
      await action('Открыть настройки').click();
      await action('Модели и подключения').click();
      await action('API-ключ LLM').fill('qa-key');
      await action('Название модели').fill('gpt-4.1');
      if (width === 320 || width === 390) {
        await entry.getByText('Сохранить настройки',{exact:true}).click();
        await action('Интернет-поиск').click();
        await action('Разрешить веб-поиск').click();
        await action('Поиск Tavily').click();
        await action('Ключ Tavily').fill('tvly-qa-only');
      }
      await entry.getByText('Сохранить настройки',{exact:true}).click();
      await entry.getByLabel(/Чат, back/i).click();
      assert.equal(await composer.inputValue(),unsent);
      assert.deepEqual(requests,[]);
      if (width === 320) {
        const artwork = entry.getByTestId("nebula-home-empty-state").getByTestId("nebula-home-approved-art");
        await composer.blur();
        await artwork.waitFor();
        // A user click waits for the returning navigation screen to be stable.
        await composer.click();
        assert(await composer.evaluate(el=>el===document.activeElement), "Returning composer receives focus");
        await artwork.waitFor({state:"hidden"});
        await composer.blur();
        await artwork.waitFor();
        assert.equal(await composer.inputValue(),unsent);
      }
      async function openByQuestion(question,query,note) {
        await action('Новый диалог').click();
        replies.push({tool:'search_local_notes',args:{query}},{answer:'Нашлось в памяти.',source:note.id});
        await composer.fill(question);
        await action('Отправить запрос').click();
        await entry.getByText('Нашлось в памяти.',{exact:true}).waitFor();
        assert.equal(await entry.getByText(/В памяти ничего не нашлось/).count(),0);
        await action('Сохранить ответ в заметки').waitFor();
        await composer.fill(unsent);
        await action('Открыть запись '+note.title).click();
        await entry.getByTestId('note-read-body').getByText(note.payload.body,{exact:true}).waitFor();
        assert.equal(await entry.getByLabel(/раздел|папк|теги/i).count(),0);
      }
      for (const [i,{title,body,question,query}] of examples.entries()) {
        await action('Новый диалог').click();
        const draft = {tool:'draft_memory_fact',args:{title,body:i===1 ? 'Черновой текст' : body,kind:'note',date:i===1?'2026-12-11':null,person:i===1?'Лина':null}};
        const dictated = 'Запомни. '+body;
        replies.push({...draft,dictated},{answer:'Проверьте текст.'});
        await dictate(composer,dictated,i===0 ? dictated.replace('840','940') : undefined);
        assert.equal((await savedNotes()).length,i+1);
        await action('Отправить запрос').click();
        await entry.getByText('Проверьте текст.',{exact:true}).waitFor();
        await action('Сохранить').waitFor();
        assert.equal((await savedNotes()).length,i+1);
        assert.equal(await entry.getByLabel(/раздел|папк|теги/i).count(),0);
        assert.equal(await action('Сохранить ответ в заметки').count(),0);
        assert.equal(await entry.getByText(/В памяти ничего не нашлось|Запись ещё не сохранена/).count(),0);
        if (i===0) {
          if (width===320) {
            await entry.setViewportSize({width,height:355});
            await action('Проверить запись').click();
            assert.equal(await action('Текст черновика').inputValue(),body);
            assert.equal(await action('Сохранить').count(),1);
          }
          await action('Отменить сохранение').click();
          if (width===320) await entry.setViewportSize({width,height:800});
          await action('Сохранить').waitFor({state:'hidden'});
          assert.equal((await savedNotes()).length,1);
          replies.push(draft,{answer:'Подтвердите запись.'});
          await composer.fill('Всё же сохрани.');
          await action('Отправить запрос').click();
          await entry.getByText('Подтвердите запись.',{exact:true}).waitFor();
        } else {
          const calls = requests.length;
          await action('Изменить запись перед сохранением').click();
          await action('Текст черновика').fill(body);
          assert(await action('Сохранить').isDisabled());
          await action('Убрать связь').click();
          await action('Дата события').fill('2026-02-29');
          assert(await action('Сохранить').isDisabled());
          await action('Дата события').fill('2026-12-18');
          assert(await action('Сохранить').isEnabled());
          if (process.env.SCREENSHOT_DIR) await entry.screenshot({path:path.join(process.env.SCREENSHOT_DIR,`draft-correction-${width}.png`)});
          await action('Закрыть панель Изменить запись').click();
          await entry.getByTestId('chat-draft-card').getByText(body,{exact:true}).waitFor();
          assert.equal((await savedNotes()).length,i+1);
          assert.equal(requests.length,calls);
        }
        await entry.getByTestId("action-hint").waitFor({state:"hidden"});
        // A new footer changes FlatList height. Wait for its own scroll to
        // finish, without helping the page by scrolling the button into view.
        await entry.waitForFunction(() => {
          const save = document.querySelector('[aria-label="Сохранить"]')?.getBoundingClientRect();
          const input = document.querySelector('[aria-label="Сообщение ассистенту"]')?.getBoundingClientRect();
          const list = document.querySelector('[data-testid="chat-message-list"]')?.getBoundingClientRect();
          return save && input && list && save.height > 0 && save.top >= list.top &&
            save.bottom <= Math.min(input.top,list.bottom);
        });
        await captureAction(`save-${i}`, 'Сохранить', entry);
        await action('Сохранить').click();
        await entry.getByText('Сохранено в памяти.',{exact:true}).waitFor();
        if (i === 1) {
          const notes = await savedNotes();
          const saved = notes.find(n => n.title === title);
          assert.equal(saved.payload.date, '2026-12-18');
          assert.equal(saved.valid_from, saved.payload.date);
          assert(!notes.some(n => n.title === 'Лина'));
        }
        assert.equal(await action('Сохранить ответ в заметки').count(),0);
        assert.equal(await entry.getByText(/Запись ещё не сохранена/).count(),0);
        assert.equal(await entry.getByTestId('chat-draft-card').count(),0);
        if (i===0 && width===320) {
          await entry.reload();
          await entry.getByText('Сохранено в памяти.',{exact:true}).waitFor();
          assert.equal(await action('Сохранить ответ в заметки').count(),0);
          assert.equal(await entry.getByText(/В памяти ничего не нашлось|Запись ещё не сохранена/).count(),0);
        }
        if (process.env.SCREENSHOT_DIR) await entry.screenshot({path:path.join(process.env.SCREENSHOT_DIR,`receipt-${width}-${i}.png`)});
        const beforeOpen = requests.length;
        await action('Открыть запись '+title).click();
        await entry.getByTestId('note-read-body').getByText(body,{exact:true}).waitFor();
        await entry.getByLabel(/back/i).click();
        await action('Открыть запись '+title).waitFor();
        assert.equal(requests.length,beforeOpen);
        const notes = await savedNotes();
        assert.equal(notes.length,i+2);
        const note = notes.find(n=>n.title===title);
        assert.equal(note.payload.body,body);
        await openByQuestion(question,query,note);
        if (process.env.SCREENSHOT_DIR) await entry.screenshot({path:path.join(process.env.SCREENSHOT_DIR,`source-${width}-${i}.png`)});
        await entry.getByLabel(/back/i).click();
        await action('Открыть запись '+title).waitFor();
        assert.equal(await composer.inputValue(),unsent);
        assert.deepEqual(await savedNotes(),notes);
      }
      // Edit an original from chat. User aliases must survive
      // the edit, and saving locally must not require another model call.
      const original = (await savedNotes()).find(n=>n.title==='Без сети');
      assert.equal(original.payload.tags,undefined);
      await openByQuestion('Какого оттенка моя записная книжка?','индиго',original);
      const beforeEdit = requests.length;
      await action('Редактировать запись').click();
      const corrected = 'Блокнот цвета индиго с золотой каймой';
      await action('Текст заметки').fill(corrected);
      await entry.getByTestId('note-metadata-toggle').click();
      assert.equal(await action('Другие имена и прозвища').inputValue(),'Синий блокнот');
      assert.equal(await entry.getByLabel(/раздел|папк|теги/i).count(),0);
      await action('Сохранить запись').click();
      await action('Открыть запись Без сети').waitFor();
      assert.equal(await composer.inputValue(),unsent);
      const afterEdit = await savedNotes();
      assert.equal(afterEdit.length,examples.length+1);
      const revision = afterEdit.find(n=>n.id===original.id);
      assert.equal(revision.collection_id,original.collection_id);
      assert.equal(revision.record_version,original.record_version+1);
      assert.equal(revision.payload.body,corrected);
      assert.equal(revision.payload.tags,undefined);
      assert.equal(requests.length,beforeEdit);
      assert.equal(replies.length,0);
      assert(requests.every(url=>url.startsWith('https://api.openai.com/v1/')));
      if (width === 320 || width === 390) {
        for (const allow of [false,true]) {
          const query = allow ? "Время работы музея" : "Адрес моей встречи";
          const answer = allow ? "Проверка завершена" : "Продолжаю без поиска";
          await action('Новый диалог').click();
          replies.push({tool:'search_web',args:{query}}, {answer});
          await composer.fill(allow ? "Уточни расписание музея" : "Где я встречаюсь с коллегой?");
          await action('Отправить запрос').click();
          await entry.getByText(query,{exact:true}).waitFor();
          await entry.getByText(/Отправить поисковый запрос в Tavily/).waitFor();
          await action('Статус помощника: Жду подтверждения').waitFor();
          assert.deepEqual(webQueries,[]);
          if (!allow) await captureAction("search-consent", "Продолжить без интернета", entry);
          await action(allow ? 'Отправить один раз' : 'Продолжить без интернета').click();
          await entry.getByText(answer,{exact:true}).waitFor();
          assert.deepEqual(webQueries,allow ? [query] : []);
        }
        assert.equal(replies.length,0);
        console.log(`PASS ${width}px: scripted search denial and exact single-query approval, intercepted transport`);
      }
      if (width === 390) {
        await action('Открыть настройки').click();
        await action('Интернет-поиск').click();
        await action('Поиск Встроенный OpenAI').click();
        await entry.getByText('Сохранить настройки',{exact:true}).click();
        await entry.getByLabel(/Чат, back/i).click();
        await action('Новый диалог').click();
        for (const native of [true,false]) {
          const answer = native ? "Поиск разрешён" : "Ответ без поиска";
          // Even an explicit command goes through the consent card with the exact query.
          if (native) replies.push({native:false,tool:'request_online_access',args:{query:"Время заката"}},
            {native:true,publicQuery:"Время заката",answer:'Результат поиска'});
          replies.push({native:false, answer});
          await composer.fill(native ? "Найди в интернете время заката" : "Что мы обсуждали?");
          await action('Отправить запрос').click();
          if (native) {
            await action('Статус помощника: Жду подтверждения').waitFor();
            await captureAction("native-consent", "Разрешить для этого ответа", entry);
            await action('Разрешить для этого ответа').click();
          }
          await entry.getByText(answer,{exact:true}).waitFor();
        }
        for (const allow of [false, true]) {
          const question = allow ? "Во сколько сегодня закат?" : "Когда откроется выставка?";
          const answer = allow ? "Закат проверен" : "Расписание не проверено";
          const query=allow ? 'Время заката в Казани' : 'Часы работы выставки';
          replies.push({native:false,tool:'request_online_access',args:{query}});
          if (allow) replies.push({native:true,publicQuery:query,answer:'Результат поиска'});
          replies.push({native:false,answer});
          await composer.fill(question);
          await action('Отправить запрос').click();
          await action('Статус помощника: Жду подтверждения').waitFor();
          await entry.getByText(/Разрешить OpenAI поиск для этого ответа/).waitFor();
          await entry.getByText(query,{exact:true}).waitFor();
          await action(allow ? 'Разрешить для этого ответа' : 'Продолжить без интернета').click();
          await entry.getByText(answer,{exact:true}).waitFor();
        }
        assert.equal(replies.length,0);
        console.log("PASS 390px: native search for explicit and ordinary questions, scoped approval and refusal");

      }
      // A separate restored fixture exercises navigation, not model selection.
      if ([320,390,430].includes(width)) {
        const beforeSource=requests.length;
        await entry.evaluate(() => {
          const key=Object.keys(localStorage).find(k=>k.startsWith("qa.chats."));
          const source={conversationId:"garden",rowId:"fact",role:"user",version:"a".repeat(64)};
          const base={title:"Сад",createdAt:"2026-01-01",updatedAt:"2026-01-01",drafts:[],question:""};
          localStorage.setItem(key,JSON.stringify([
            {...base,id:"active",question:"Я ещё пишу…",updatedAt:"2026-01-02",rows:[
              {role:"user",id:"ask",text:"Какой размер?"},
              {role:"assistant",id:"a",text:"Вы уточнили размер.",historySources:[source,
                {...source,rowId:"other",version:"b".repeat(64)}],historyCitations:[1]}]},
            {...base,id:"garden",rows:[{role:"user",id:"fact",text:"Исправляю размер теплицы на 3 × 4."},
              {role:"user",id:"other",text:"Сделать дорожку"}]},
          ]));
        });
        await entry.reload();
        const label="Открыть источник. Ваше сообщение · 1";
        const link=action(label);
        await link.waitFor();
        assert.equal(await action("Открыть источник. Ваше сообщение · 2").count(),0);
        const bounds=await link.boundingBox();
        assert(bounds && bounds.height>=48 && bounds.width>=48 && bounds.x>=0 && bounds.x+bounds.width<=width);
        await captureAction("history-source",label,entry);
        await link.click();
        await entry.getByText("Исправляю размер теплицы на 3 × 4.",{exact:true}).waitFor();
        await action("Закрыть панель Исходное сообщение").click();
        await action("Закрыть панель Исходное сообщение").waitFor({state:"hidden"});
        assert.equal(await composer.inputValue(),"Я ещё пишу…");
        assert.equal(requests.length,beforeSource);
        console.log("PASS "+width+"px: local conversation source, return and unsent draft");
        if (width===320) {
          const notesBefore=await savedNotes();
          await action("Сохранить ответ в заметки").click();
          await entry.getByText(/Черновик из ответа ИИ/).waitFor();
          await entry.evaluate(()=>{
            const key=Object.keys(localStorage).find(k=>k.startsWith("qa.chats."));
            localStorage.setItem(key,JSON.stringify(JSON.parse(localStorage.getItem(key)).filter(c=>c.id!=="garden")));
          });
          await action("Сохранить запись").click();
          await entry.getByText(/Исходные сообщения изменились или недоступны/).waitFor();
          assert.deepEqual(await savedNotes(),notesBefore);
          assert.equal(requests.length,beforeSource);
          console.log("PASS 320px: deleting an original with its reply editor open prevents a stale save");
        }
      }
      assert.deepEqual(errors,[]);
      console.log(`PASS ${width}px: scripted portions of X002/X011/X014 voice setup, dictated draft, manual correction, dismissal, one approval, source + Back, offline manual note and correction`);
      await entry.close();

    }
  } catch (error) {
    // Synthetic QA data only; capture the actual failing production screen.
    if (process.env.SCREENSHOT_DIR && currentPage && !currentPage.isClosed()) {
      await currentPage.screenshot({ path: path.join(process.env.SCREENSHOT_DIR, 'failure.png') }).catch(() => {});
    }
    throw error;
  } finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); }
})().catch(error => {
  console.error(error);
  // In GitHub Actions this becomes an annotation, readable without the raw log.
  if (process.env.GITHUB_ACTIONS) console.log('::error title=Browser acceptance::' + String(error && (error.stack || error.message) || error).slice(0, 1800).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A'));
  process.exitCode = 1;
});


