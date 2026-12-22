import { test, expect, type Page } from "@playwright/test";

// Contract double only: never exercises a real microphone or remote speech service.
async function installSpeechDouble(page: Page) {
  await page.addInitScript(() => {
    class FakeSpeech {
      lang = ""; continuous = false; interimResults = false;
      onspeechstart: (() => void) | null = null; onspeechend: (() => void) | null = null;
      onaudiostart: (() => void) | null = null; onstart: (() => void) | null = null; onend: (() => void) | null = null;
      onresult: ((event: unknown) => void) | null = null; onerror: ((event: unknown) => void) | null = null;
      constructor() {
        const win=window as unknown as {speech:FakeSpeech;speechInstances?:FakeSpeech[]};
        win.speech=this;(win.speechInstances??=[]).push(this);
        sessionStorage.setItem("sonnic.test.speechConstructors",String(Number(sessionStorage.getItem("sonnic.test.speechConstructors")||0)+1));
      }
      start() {
        sessionStorage.setItem("sonnic.test.speechStarts",String(Number(sessionStorage.getItem("sonnic.test.speechStarts")||0)+1));
        this.onstart?.(); this.onaudiostart?.();
      }
      stop() { this.onend?.(); }
      abort() { this.onend?.(); }
      emit(text: string, isFinal = true) { this.onresult?.({results:[{isFinal,0:{transcript:text}}]}); }
      snapshot(parts: {text: string; final: boolean}[]) {
        this.onresult?.({results:parts.map(p=>({isFinal:p.final,0:{transcript:p.text}}))});
      }
      phraseProgress() {
        // Provider compatibility regression: partial hypotheses incorrectly
        // arrive as distinct final slots when interim results are requested.
        const versions = ["еду", "еду на", "еду на чёрной", "еду на чёрной машине",
          "еду на чёрной машине", "еду на чёрной машине по", "еду на чёрной машине по бескрайним",
          "еду на чёрной машине по бескрайним просторам"];
        const parts: {text: string; final: boolean}[] = [];
        for (const text of this.interimResults ? versions : versions.slice(-1)) {
          parts.push({text, final:true}); this.snapshot(parts);
        }
      }
      fail(error: string) { this.onerror?.({error}); }
    }
    Object.defineProperty(window,"SpeechRecognition",{configurable:true,value:FakeSpeech});
  });
}

test("speech contract: append final text, preserve draft, edit and submit", async ({ page }) => {
  await installSpeechDouble(page);
  await page.goto("/");
  await page.locator("#dream").fill("Мне приснился знакомый дом.");
  await page.getByLabel("Язык распознавания", {exact:true}).selectOption("en-US");
  await page.getByRole("button", {name:"Наговорить сон"}).click();
  await expect(page.getByText("Слушаем… Говорите о своём сне.")).toBeVisible();
  await expect(page.getByRole("button", {name:"Посмотреть демо-разбор"})).toBeDisabled();
  expect(await page.evaluate(() => (window as unknown as {speech:{lang:string}}).speech.lang)).toBe("en-US");
  await page.evaluate(() => (window as unknown as {speech:{emit:(s:string)=>void}}).speech.emit("I saw clear water and a key."));
  await page.getByRole("button", {name:"Остановить и вставить"}).click();
  await expect(page.locator("#dream")).toHaveValue("Мне приснился знакомый дом.\nI saw clear water and a key.");
  await page.locator("#dream").fill("Мне приснился дом и прозрачная вода. Это исправленный текст.");
  await page.getByRole("button", {name:"Посмотреть демо-разбор"}).click();
  await expect(page.getByRole("heading", {name:"Сначала — ваши ощущения"})).toBeVisible();
});

test("speech contract: cancellation discards transcript and ignores late events", async ({ page }) => {
  await installSpeechDouble(page); await page.goto("/");
  await page.locator("#dream").fill("Исходный текст остаётся без изменений.");
  await page.getByRole("button", {name:"Наговорить сон"}).click();
  await page.evaluate(() => (window as unknown as {speech:{emit:(s:string)=>void}}).speech.emit("Не добавлять."));
  await page.getByRole("button", {name:"Отменить запись"}).click();
  await page.evaluate(() => (window as unknown as {speech:{emit:(s:string)=>void}}).speech.emit("Поздний результат."));
  await expect(page.locator("#dream")).toHaveValue("Исходный текст остаётся без изменений.");
});

for (const [code, message] of [["not-allowed","Доступ к микрофону запрещён"],["audio-capture","Микрофон не найден"],["network","Сервис распознавания недоступен по сети"]]) {
  test(`speech contract: ${code}`, async ({ page }) => {
    await installSpeechDouble(page); await page.goto("/");
    await page.getByRole("button", {name:"Наговорить сон"}).click();
    await page.evaluate(code => (window as unknown as {speech:{fail:(s:string)=>void}}).speech.fail(code), code);
    await expect(page.getByRole("main").getByRole("alert")).toContainText(message);
    await expect(page.getByRole("button", {name:"Наговорить сон"})).toBeEnabled();
  });
}

test("speech unavailable keeps text input usable", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window,"SpeechRecognition",{value:undefined});
    Object.defineProperty(window,"webkitSpeechRecognition",{value:undefined});
  });
  await page.goto("/");
  await expect(page.getByRole("button", {name:"Наговорить сон"})).toBeDisabled();
  await expect(page.getByText("В этом браузере распознавание речи недоступно.",{exact:false})).toBeVisible();
  await expect(page.locator("#dream")).toBeEditable();
});

test("speech contract: interim text is not committed", async ({ page }) => {
  await installSpeechDouble(page); await page.goto("/");
  await page.locator("#dream").fill("Этот текст написан до начала записи.");
  await page.getByRole("button", {name:"Наговорить сон"}).click();
  await page.evaluate(() => (window as unknown as {speech:{emit:(s:string,f:boolean)=>void}}).speech.emit("Незавершённая фраза",false));
  await expect(page.locator("#dream")).toHaveValue("Этот текст написан до начала записи.");
  await page.getByRole("button", {name:"Остановить и вставить"}).click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Речь не распознана");
  await expect(page.locator("#dream")).toHaveValue("Этот текст написан до начала записи.");
});

test("speech: end before audio reports disconnect, preserves draft and never restarts", async ({ page }) => {
  await installSpeechDouble(page); await page.goto("/");await page.clock.install();
  await page.evaluate(()=>{(window as unknown as {SpeechRecognition:{prototype:{start:()=>void}}}).SpeechRecognition.prototype.start=function(this:{onstart?:()=>void}){this.onstart?.();};});
  await page.locator("#dream").fill("приснился синий попугай");
  await page.getByRole("button", {name:"Наговорить сон"}).click();
  await page.evaluate(() => (window as unknown as {speech:{onend:()=>void}}).speech.onend());
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Причина не сообщена");
  await expect(page.locator("#dream")).toHaveValue("приснился синий попугай");
  await expect(page.locator("#dream")).toBeEditable();
  await page.getByText("Подробности остановки",{exact:true}).click();
  await expect(page.locator(".voice-input code")).toContainText("ended-early; start=true; audio=false; stop=false");
  await expect(page.getByRole("button",{name:"Наговорить сон"})).toBeEnabled();
  await page.clock.fastForward(5000);
  expect(await page.evaluate(()=>(window as unknown as {speechInstances:unknown[]}).speechInstances.length)).toBe(1);
});

test("bridge speech: growing interim phrases appear only once in the main field", async ({ page }) => {
  await installSpeechDouble(page);
  await page.route("**/api/v1/bridge/config",route=>route.fulfill({json:{cases:[],automatic_dispatch:true,chatgpt_connected:true,synthetic_only:true,worker_state:"ready"}}));
  await page.goto("/bridge");
  await page.getByLabel("Ваш сон",{exact:true}).fill("Мой черновик.");
  await page.getByRole("button",{name:"Наговорить сон"}).click();
  await page.evaluate(() => (window as unknown as {speech:{phraseProgress:()=>void}}).speech.phraseProgress());
  await expect(page.locator("#bridge-dream")).toHaveValue("Мой черновик.\nеду на чёрной машине по бескрайним просторам");
  await expect(page.locator(".voice-preview")).toHaveCount(0);
  await page.getByRole("button",{name:"Остановить и вставить"}).click();
  await expect(page.getByLabel("Ваш сон",{exact:true})).toHaveValue("Мой черновик.\nеду на чёрной машине по бескрайним просторам");
});

test("bridge speech: a browser pause preserves the visible draft until explicit resume or cancel",async({page})=>{
  await installSpeechDouble(page);
  await page.route("**/api/v1/bridge/config",route=>route.fulfill({json:{cases:[],automatic_dispatch:true,synthetic_only:false,worker_state:"ready"}}));
  await page.goto("/bridge");
  await page.clock.install();
  const field=page.locator("#bridge-dream");
  await expect(field).toHaveAttribute("placeholder",/Напечатайте текст своего сна/);
  await field.fill("Черновик.");
  await page.getByRole("button",{name:"Наговорить сон"}).click();
  await page.evaluate(()=>(window as any).speech.emit("Я иду",false));
  await expect(field).toHaveValue("Черновик.\nЯ иду");
  await page.evaluate(()=>{const s=(window as any).speech;s.emit("Я иду по саду.",true);s.onend()});
  await page.clock.fastForward(15000);
  await expect(field).toHaveValue("Черновик.\nЯ иду по саду.");
  expect(await page.evaluate(()=>(window as any).speechInstances.length)).toBe(1);
  await page.getByRole("button",{name:"Продолжить диктовку"}).click();
  await page.evaluate(()=>(window as any).speech.emit("Вижу дом.",true));
  await expect(field).toHaveValue("Черновик.\nЯ иду по саду. Вижу дом.");
  await expect(page.locator(".voice-preview")).toHaveCount(0);
  await page.getByRole("button",{name:"Отменить запись"}).click();
  await expect(field).toHaveValue("Черновик.");
});

test("speech: cumulative result events and repeated callbacks insert each slot once", async ({ page }) => {
  await installSpeechDouble(page); await page.goto("/");
  await page.getByRole("button",{name:"Наговорить сон"}).click();
  await page.evaluate(() => {
    const s=(window as unknown as {speech:{snapshot:(p:{text:string;final:boolean}[])=>void}}).speech;
    s.snapshot([{text:"Мне приснился мост.",final:true}]);
    s.snapshot([{text:"Мне приснился мост.",final:true},{text:"За ним",final:false}]);
    s.snapshot([{text:"Мне приснился мост.",final:true},{text:"За ним был лес.",final:true}]);
    s.snapshot([{text:"Мне приснился мост.",final:true},{text:"За ним был лес.",final:true}]);
  });
  await page.getByRole("button",{name:"Остановить и вставить"}).click();
  await expect(page.locator("#dream")).toHaveValue("Мне приснился мост. За ним был лес.");
});

test("speech: intentional repetitions and a second recording are preserved", async ({ page }) => {
  await installSpeechDouble(page); await page.goto("/");
  await page.getByRole("button",{name:"Наговорить сон"}).click();
  await page.evaluate(() => (window as unknown as {speech:{snapshot:(p:{text:string;final:boolean}[])=>void}}).speech.snapshot([
    {text:"Я говорил: нет, нет, нет.",final:true},{text:"Там был дом.",final:true},{text:"Там был дом.",final:true}
  ]));
  await page.getByRole("button",{name:"Остановить и вставить"}).click();
  await expect(page.locator("#dream")).toHaveValue("Я говорил: нет, нет, нет. Там был дом. Там был дом.");
  await page.getByRole("button",{name:"Наговорить сон"}).click();
  await page.evaluate(()=>(window as unknown as {speech:{emit:(s:string)=>void}}).speech.emit("И ещё один дом."));
  await page.getByRole("button",{name:"Остановить и вставить"}).click();
  await expect(page.locator("#dream")).toHaveValue("Я говорил: нет, нет, нет. Там был дом. Там был дом.\nИ ещё один дом.");
});

test("speech: network failure retains transcript for explicit recovery into edited draft", async ({ page }) => {
  await installSpeechDouble(page); await page.goto("/");
  await page.locator("#dream").fill("Исходный текст.");
  await page.getByRole("button",{name:"Наговорить сон"}).click();
  await page.evaluate(() => { const s=(window as unknown as {speech:{emit:(s:string)=>void,fail:(s:string)=>void}}).speech; s.emit("Синий попугай"); s.fail("network"); });
  await expect(page.locator("#dream")).toHaveValue("Исходный текст.");
  await expect(page.getByLabel("Текст, полученный до остановки")).toHaveValue("Синий попугай");
  await page.locator("#dream").fill("Исправленный черновик.");
  await page.getByRole("button",{name:"Добавить этот текст"}).click();
  await expect(page.locator("#dream")).toHaveValue("Исправленный черновик.\nСиний попугай");
  await expect(page.getByRole("button",{name:"Добавить этот текст"})).toHaveCount(0);
});

test("speech: start constructor rejection leaves form usable", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window,"SpeechRecognition",{value:class {constructor(){throw new DOMException("denied","NotAllowedError");}}}));
  await page.goto("/"); await page.getByRole("button",{name:"Наговорить сон"}).click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Доступ к микрофону запрещён");
  await expect(page.locator("#dream")).toBeEditable();
});

test("speech: stalled startup times out without claiming to listen", async ({ page }) => {
  await installSpeechDouble(page); await page.goto("/"); await page.clock.install();
  await page.evaluate(() => { const c=(window as unknown as {SpeechRecognition:{prototype:{start:()=>void}}}).SpeechRecognition; c.prototype.start=function() {}; });
  await page.getByRole("button",{name:"Наговорить сон"}).click();
  await expect(page.getByText("Слушаем… Говорите о своём сне.")).toHaveCount(0);
  await page.clock.fastForward(21000);
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Браузер не завершил");
  await expect(page.locator("#dream")).toBeEditable();
});

test("speech: stop timeout retains interim text and ignores stale callbacks", async ({ page }) => {
  await installSpeechDouble(page); await page.goto("/"); await page.clock.install();
  await page.getByRole("button",{name:"Наговорить сон"}).click();
  await page.evaluate(() => { const s=(window as unknown as {speech:{emit:(s:string,f:boolean)=>void,stop:()=>void}}).speech; s.emit("Незавершённая фраза",false); s.stop=()=>{}; });
  await page.getByRole("button",{name:"Остановить и вставить"}).click();
  await page.clock.fastForward(11000);
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Браузер не завершил");
  await expect(page.getByLabel("Текст, полученный до остановки")).toHaveValue("Незавершённая фраза");
  await expect(page.locator("#dream")).toBeEditable();
});

test("bridge speech locks the draft and result language until recording finishes", async ({ page }) => {
  await installSpeechDouble(page);
  await page.route("**/api/v1/bridge/config",route=>route.fulfill({json:{cases:[],automatic_dispatch:true,chatgpt_connected:true,synthetic_only:true,worker_state:"ready"}}));
  await page.goto("/bridge");
  await page.getByLabel("Ваш сон",{exact:true}).fill("Мне приснился знакомый дом.");
  await page.getByRole("button",{name:"Наговорить сон"}).click();
  await expect(page.getByLabel("Ваш сон",{exact:true})).not.toBeEditable();
  await expect(page.getByRole("button",{name:"Вставить пример"})).toBeDisabled();
  await expect(page.getByLabel("Язык результата")).toBeDisabled();
  await expect(page.getByRole("button",{name:"Передать сон на разбор"})).toBeDisabled();
  await expect(page.locator('#bridge-submit-help')).toContainText('Завершите или отмените диктовку');
  await page.evaluate(()=>(window as unknown as {speech:{emit:(s:string)=>void}}).speech.emit("В окне горел свет."));
  await page.getByRole("button",{name:"Остановить и вставить"}).click();
  await expect(page.getByLabel("Ваш сон",{exact:true})).toHaveValue("Мне приснился знакомый дом.\nВ окне горел свет.");
  await expect(page.getByLabel("Ваш сон",{exact:true})).toBeEditable();
  await expect(page.getByLabel("Язык результата")).toBeEnabled();
});



test("speech: a browser end waits for a user click instead of repeatedly reopening the microphone",async({page})=>{
  await installSpeechDouble(page);await page.goto('/');await page.clock.install();
  await page.locator('#dream').fill('Мой черновик.');
  await page.getByRole('button',{name:'Наговорить сон'}).click();
  await page.evaluate(()=>{
    const win=window as any;
    win.speech.emit('Я стоял у реки.');
    win.lateSpeechResult=win.speech.onresult;win.lateSpeechEnd=win.speech.onend;
    win.speech.onend();
  });
  await expect(page.locator('.voice-status')).toContainText('Диктовка на паузе');
  await expect(page.getByRole('button',{name:'Продолжить диктовку'})).toBeEnabled();
  await expect(page.getByRole('button',{name:'Остановить и вставить'})).toBeEnabled();
  await page.clock.fastForward(120000);
  await page.evaluate(()=>{for(let n=0;n<20;n++)(window as any).lateSpeechEnd?.();});
  expect(await page.evaluate(()=>sessionStorage.getItem('sonnic.test.speechStarts'))).toBe('1');
  await expect(page.locator('.voice-status')).toContainText('Диктовка на паузе');
  await page.getByRole('button',{name:'Продолжить диктовку'}).click();
  await expect(page.locator('.voice-status')).toContainText('Слушаем');
  await page.evaluate(()=>{
    const win=window as any;
    win.lateSpeechResult?.({results:[{isFinal:true,0:{transcript:'Поздний старый фрагмент.'}}]});
    win.speech.emit('За водой был дом.');win.speech.emit('За водой был дом.');
  });
  await expect(page.locator('.voice-preview')).toHaveText('Я стоял у реки. За водой был дом.');
  await page.getByRole('button',{name:'Остановить и вставить'}).click();
  await expect(page.locator('#dream')).toHaveValue('Мой черновик.\nЯ стоял у реки. За водой был дом.');
  expect(await page.evaluate(()=>sessionStorage.getItem('sonnic.test.speechStarts'))).toBe('2');
});

test("speech: no-speech pauses without restart and an intentional repeated phrase survives manual resume",async({page})=>{
  await installSpeechDouble(page);await page.goto('/');await page.clock.install();
  await page.getByRole('button',{name:'Наговорить сон'}).click();
  await page.evaluate(()=>{const s=(window as any).speech;s.emit('Там был дом.');s.fail('no-speech');});
  await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0);
  await page.clock.fastForward(60000);
  expect(await page.evaluate(()=>sessionStorage.getItem('sonnic.test.speechStarts'))).toBe('1');
  await page.getByRole('button',{name:'Продолжить диктовку'}).click();
  await page.evaluate(()=>(window as any).speech.emit('Там был дом.'));
  await page.getByRole('button',{name:'Остановить и вставить'}).click();
  await expect(page.locator('#dream')).toHaveValue('Там был дом. Там был дом.');
});

for(const action of ['stop','cancel'])test(`speech: ${action} from browser pause never restarts`,async({page})=>{
  await installSpeechDouble(page);await page.goto('/');await page.clock.install();
  await page.locator('#dream').fill('Черновик.');
  await page.getByRole('button',{name:'Наговорить сон'}).click();
  await page.evaluate(()=>{const s=(window as any).speech;s.emit('Синий попугай у окна.');s.onend();});
  await page.getByRole('button',{name:action==='stop'?'Остановить и вставить':'Отменить запись'}).click();
  await page.clock.fastForward(310000);
  await expect(page.locator('#dream')).toHaveValue(action==='stop'?'Черновик.\nСиний попугай у окна.':'Черновик.');
  await expect(page.locator('.voice-preview')).toHaveCount(0);
  expect(await page.evaluate(()=>sessionStorage.getItem('sonnic.test.speechStarts'))).toBe('1');
});

test("speech: a refused manual resume preserves text and does not loop permission requests",async({page})=>{
  await installSpeechDouble(page);await page.goto('/');await page.clock.install();
  await page.locator('#dream').fill('Черновик.');
  await page.getByRole('button',{name:'Наговорить сон'}).click();
  await page.evaluate(()=>{
    const win=window as any;win.speech.emit('У реки стоял дом.');win.speech.onend();
    win.SpeechRecognition.prototype.start=()=>{throw new DOMException('denied','NotAllowedError');};
  });
  await page.clock.fastForward(2000);
  await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0);
  await page.getByRole('button',{name:'Продолжить диктовку'}).click();
  await expect(page.getByRole('main').getByRole('alert')).toContainText('Доступ к микрофону запрещён');
  await expect(page.getByLabel('Текст, полученный до остановки')).toHaveValue('У реки стоял дом.');
  await expect(page.locator('#dream')).toHaveValue('Черновик.');
  await page.clock.fastForward(310000);
  expect(await page.evaluate(()=>(window as any).speechInstances.length)).toBe(2);
});

test("speech: a quiet minute does not stop a still-open microphone or create a new recognizer",async({page})=>{
  await installSpeechDouble(page);await page.goto('/');await page.clock.install();
  await page.getByRole('button',{name:'Наговорить сон'}).click();
  await page.evaluate(()=>(window as any).speech.emit('Я плыл на лодке.'));
  await page.clock.fastForward(90000);
  await expect(page.locator('.voice-status')).toContainText('Слушаем');
  await expect(page.getByRole('button',{name:'Остановить и вставить'})).toBeEnabled();
  expect(await page.evaluate(()=>sessionStorage.getItem('sonnic.test.speechStarts'))).toBe('1');
  await page.getByRole('button',{name:'Остановить и вставить'}).click();
  await expect(page.locator('#dream')).toHaveValue('Я плыл на лодке.');
});

for(const resume of [false,true])test(`speech: manual pauses never extend five-minute session (resume=${resume})`,async({page})=>{
  await installSpeechDouble(page);await page.goto('/');await page.clock.install();
  await page.getByRole('button',{name:'Наговорить сон'}).click();
  await page.evaluate(()=>(window as any).speech.emit('Первая часть сна.'));
  await page.clock.fastForward(149000);
  await page.evaluate(()=>(window as any).speech.onend());
  if(resume){
    await page.getByRole('button',{name:'Продолжить диктовку'}).click();
    await page.evaluate(()=>(window as any).speech.emit('Вторая часть сна.'));
  }
  await page.clock.fastForward(151001);
  await expect(page.locator('#dream')).toHaveValue(resume?'Первая часть сна. Вторая часть сна.':'Первая часть сна.');
  await expect(page.locator('.voice-status')).toContainText('Запись достигла 5 минут');
  await page.clock.fastForward(60000);
  expect(await page.evaluate(()=>sessionStorage.getItem('sonnic.test.speechStarts'))).toBe(resume?'2':'1');
});

test("speech: leaving a paused session never starts another microphone",async({page})=>{
  await installSpeechDouble(page);await page.goto('/');await page.clock.install();
  await page.getByRole('button',{name:'Наговорить сон'}).click();
  await page.evaluate(()=>{const s=(window as any).speech;s.emit('Перед переходом.');s.onend();});
  await page.getByRole('link',{name:'Разбор через ChatGPT',exact:true}).click();
  await page.clock.fastForward(310000);
  await expect(page.locator('#bridge-dream')).toBeVisible();
  expect(await page.evaluate(()=>sessionStorage.getItem('sonnic.test.speechStarts'))).toBe('1');
});

test("speech: manual stop in a silent resumed round keeps earlier final text",async({page})=>{
  await installSpeechDouble(page);await page.goto('/');await page.clock.install();
  await page.locator('#dream').fill('Черновик.');
  await page.getByRole('button',{name:'Наговорить сон'}).click();
  await page.evaluate(()=>{const s=(window as any).speech;s.emit('У реки был дом.');s.onend();});
  await page.getByRole('button',{name:'Продолжить диктовку'}).click();
  await page.evaluate(()=>{const s=(window as any).speech;s.stop=()=>{s.onerror?.({error:'no-speech'});s.onend?.();};});
  await page.getByRole('button',{name:'Остановить и вставить'}).click();
  await expect(page.locator('#dream')).toHaveValue('Черновик.\nУ реки был дом.');
  await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0);
  expect(await page.evaluate(()=>sessionStorage.getItem('sonnic.test.speechStarts'))).toBe('2');
});

for(const ending of ['end','no-speech'])test(`speech: manual ${ending} keeps an unfinished tail after resume`,async({page})=>{
  await installSpeechDouble(page);await page.goto('/');await page.clock.install();
  await page.locator('#dream').fill('Черновик.');
  await page.getByRole('button',{name:'Наговорить сон'}).click();
  await page.evaluate(()=>{const s=(window as any).speech;s.emit('У реки был дом.');s.onend();});
  await page.getByRole('button',{name:'Продолжить диктовку'}).click();
  await page.evaluate(ending=>{
    const s=(window as any).speech;s.emit('За домом ещё',false);
    if(ending==='no-speech')s.stop=()=>{s.onerror?.({error:'no-speech'});s.onend?.();};
  },ending);
  await page.getByRole('button',{name:'Остановить и вставить'}).click();
  await expect(page.locator('#dream')).toHaveValue('Черновик.');
  await expect(page.getByLabel('Текст, полученный до остановки')).toHaveValue('У реки был дом. За домом ещё');
  await expect(page.getByRole('main').getByRole('alert')).toContainText('Последняя фраза могла распознаться не полностью. Проверьте текст.');
  expect(await page.evaluate(()=>sessionStorage.getItem('sonnic.test.speechStarts'))).toBe('2');
});

for(const width of [320,360,390,430])for(const en of [false,true])test(`bridge paused dictation has clear phone controls (${width}px ${en?'EN':'RU'})`,async({page})=>{
  await page.setViewportSize({width,height:844});await installSpeechDouble(page);
  await page.addInitScript(lang=>localStorage.setItem('sonnic.bridge.uiLocale',lang),en?'en':'ru');
  await page.route('**/api/v1/bridge/config',route=>route.fulfill({json:{cases:[],processing_provider:'xai',processing_transport:'xai_api',processor_connected:true,automatic_dispatch:true,chatgpt_connected:true,synthetic_only:true,personal_input_enabled:false,worker_state:'ready'}}));
  await page.goto('/bridge');await page.clock.install();
  const dream=page.locator('#bridge-dream');await dream.fill(en?'My original dream.':'Мой исходный сон.');
  await page.getByRole('button',{name:en?'Speak your dream':'Наговорить сон'}).click();
  await page.evaluate(text=>{const s=(window as any).speech;s.emit(text);s.onend();},en?'A blue bird.':'Синяя птица.');
  const resume=page.getByRole('button',{name:en?'Resume dictation':'Продолжить диктовку'});
  await resume.scrollIntoViewIfNeeded();await expect(resume).toBeInViewport();
  await expect(page.locator('.voice-status')).toContainText(en?'Dictation paused':'Диктовка на паузе');
  await expect(page.locator('.voice-input .recording')).toHaveCount(0);
  expect((await resume.boundingBox())!.height).toBeGreaterThanOrEqual(52);
  await expect(dream).not.toBeEditable();
  await expect(page.locator('#bridge-submit-help')).toContainText(en?'dictation':'диктовку');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({path:`test-results/voice-paused-${en?'en':'ru'}-${width}-${test.info().project.name}.png`,fullPage:true});
  await page.clock.fastForward(60000);
  expect(await page.evaluate(()=>sessionStorage.getItem('sonnic.test.speechStarts'))).toBe('1');
  await page.getByRole('button',{name:en?'Stop and insert':'Остановить и вставить'}).click();
  await expect(dream).toBeEditable();
  await expect(dream).toHaveValue(en?'My original dream.\nA blue bird.':'Мой исходный сон.\nСиняя птица.');
  await page.getByRole('checkbox').check();
  await expect(page.getByRole('button',{name:en?'Send dream for reflection':'Передать сон на разбор'})).toBeEnabled();
});

test("bridge defaults to interface speech, with an independent language override",async({page})=>{
  await installSpeechDouble(page);
  await page.route("**/api/v1/bridge/config",route=>route.fulfill({json:{cases:[],automatic_dispatch:true,processor_connected:true,processing_provider:"openai",processing_transport:"openai_api",personal_input_enabled:true,synthetic_only:false}}));
  await page.goto("/bridge");
  const language=page.locator(".voice-language select");
  await expect(language).not.toBeVisible();
  await expect(language).toHaveValue("ru-RU");
  await page.getByRole("button",{name:"Switch interface to English"}).click();
  await expect(language).toHaveValue("en-US");
  await page.locator(".bridge-form-options summary").click();
  await language.selectOption("ar-SA");
  await page.locator(".bridge-form-options summary").click();
  await page.locator(".mic-start").click();
  expect(await page.evaluate(()=>(window as unknown as {speech:{lang:string}}).speech.lang)).toBe("ar-SA");
  await expect(page.locator("#bridge-locale")).toHaveValue("en-US");
  await page.locator(".voice-controls .text-button").click();
  await expect(page.locator(".mic-start")).toBeEnabled();
});

for (const denied of [false,true]) test("screen lock during dictation and hidden page flush, denied="+denied,async({page})=>{
  await installSpeechDouble(page);
  await page.addInitScript(deny=>{
    Object.defineProperty(navigator,"wakeLock",{value:{request:async(type:string)=>{
      if(deny) throw new Error("denied");
      document.documentElement.dataset.lock=type;
      return Object.assign(new EventTarget(),{release:async()=>{document.documentElement.dataset.lock="off";}});
    }}});
  },denied);
  await page.goto("/");
  await page.locator(".mic-start").click();
  if(denied) await expect(page.getByText(/Экран может погаснуть/)).toBeVisible();
  else await expect(page.locator("html")).toHaveAttribute("data-lock","screen");
  await page.evaluate(()=>{
    (window as any).speech.emit("Мне приснился дом у моря");
    (window as any).speech.emit("");
    Object.defineProperty(document,"hidden",{value:true});
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(page.locator("#dream")).toHaveValue("Мне приснился дом у моря");
  if(!denied) await expect(page.locator("html")).toHaveAttribute("data-lock","off");
});
