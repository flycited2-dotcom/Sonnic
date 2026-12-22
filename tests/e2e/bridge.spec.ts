import { test, expect, type Page } from "@playwright/test";

const jobId = "8d279b4a-d4b4-48ea-a5e3-56f7e30ee0b2";
const hash = "a".repeat(64);
const dreamText = "Мне приснился синий попугай, который сидел у окна.";
const answer = { locale: "ru-RU", origin_verified: false, data_class: "personal", outcome: "reflection", safe_message: null,
  reflection: { title: "Синий попугай у окна", symbols: [{ label: "Попугай", evidence: "синий попугай" }],
    summary: "В рассказе выделяются попугай и окно; их личное значение зависит от ваших ассоциаций.", key_connection: "Можно сопоставить образ птицы с тем, что сейчас просится наружу.", reflection_question: "Что вы чувствовали, глядя на попугая?" } };
const config = { processing_provider: "chatgpt", processing_transport: "chatgpt_browser", processor_connected: true, automatic_dispatch: true, chatgpt_connected: true, worker_state: "ready", oauth_configured: true, personal_input_enabled: true, synthetic_only: false,
  mcp_url: "https://sonnic.example/mcp", cases: [
    { id: "blue-parrot-ru", dream_text: "приснился синий попугай", locale: "ru-RU" },
  ] };
function snapshot(state: string, extra: Record<string, unknown> = {}) {
  return { job_id: jobId, state, attempt: state === "queued" ? 0 : 1, data_class: "personal", dream_text: dreamText,
    error: null, candidate: state === "awaiting_review" ? answer : null, result: state === "completed" ? answer : null,
    output_sha256: state === "awaiting_review" ? hash : null, can_retry: ["failed", "expired"].includes(state), ...extra };
}
async function mockBase(page: Page) {
  await page.route("**/api/v1/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/v1/bridge/config") return route.fulfill({ json: config });
    if (path === "/api/v1/config") return route.fulfill({ json: { ai_mode: "demo", supported_locales: ["ru-RU", "en-US"] } });
    if (path === "/api/v1/sessions/guest") return route.fulfill({ json: { guest_session_id: "test-owner" } });
    if (path === "/api/v1/bridge/jobs") return route.fulfill({ status: 201, json: { job_id: jobId, automatic_dispatch: false } });
    return route.fulfill({ status: 404, json: { detail: "job_not_found" } });
  });
}
async function restore(page: Page) {
  await page.addInitScript(({id,key}) => {
    sessionStorage.setItem("sonnic.bridge.job", id);
    sessionStorage.setItem(`sonnic.bridge.claim.${id}`, key);
  }, {id: jobId, key: "09aac5c3-7ef7-4538-9be2-06026020830e"});
}

for (const width of [320,360,390,430]) {
  test(`OpenAI consent, voice controls and answer fit phone ${width}`,async({page})=>{
    await page.setViewportSize({width,height:900});
    await mockBase(page);
    const english=width===360||width===430;
    const selected={...config,processing_provider:'openai',processing_transport:'openai_api'};
    let completed=false;
    let sends=0;
    await page.route('**/api/v1/bridge/config',route=>route.fulfill({json:selected}));
    await page.route('**/api/v1/bridge/jobs',route=>{
      sends++;
      expect(route.request().postDataJSON()).toMatchObject({
        expected_processing_provider:'openai',expected_processing_transport:'openai_api'});
      return route.fulfill({status:201,json:{job_id:jobId,automatic_dispatch:true}});
    });
    await page.route(`**/api/v1/bridge/jobs/${jobId}`,route=>route.fulfill({json:snapshot(completed?'completed':'leased')}));
    await page.goto('/bridge');
    if(english)await page.getByRole('button',{name:'Switch interface to English'}).click();
    const send=page.getByRole('button',{name:english?'Send dream for reflection':'Передать сон на разбор'});
    await page.getByLabel(english?'Your dream':'Ваш сон',{exact:true}).fill(dreamText);
    await expect(send).toBeDisabled();
    await page.locator('.bridge-privacy-details summary').click();
    await expect(page.locator('.bridge-privacy-details')).toContainText(english?'external service':'внешнему сервису');
    await page.locator('.bridge-privacy-details summary').click();
    await page.getByRole('checkbox').check();
    await send.click();
    await expect(page.getByRole('heading',{name:english?'The service is reflecting on the dream':'Сервис разбирает сон'})).toBeVisible();
    completed=true;
    await expect(page.locator('.bridge-answer h2')).toHaveText(answer.reflection.title,{timeout:12000});
    expect(sends).toBe(1);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
    const bounds=await page.locator('.bridge-answer h2').boundingBox();
    expect(bounds&&bounds.y>=0&&bounds.y<900).toBeTruthy();
    await page.screenshot({path:`test-results/openai-phone-${width}-${test.info().project.name}.png`,fullPage:true});
  });
}

async function fillDream(page: Page) {
  await page.getByLabel("Ваш сон").fill(dreamText);
  await page.getByRole("checkbox").check();
}

for (const provider of ["xai","chatgpt"]) {
for (const english of [false,true]) {
  test(`compact consent keeps processing details available without provider branding (${provider}, ${english?'EN':'RU'})`, async ({page})=>{
    await mockBase(page);
    let submitted:unknown;
    const transport=provider==="xai"?"xai_api":"chatgpt_browser";
    await page.route("**/api/v1/bridge/jobs",route=>{submitted=route.request().postDataJSON();return route.fulfill({status:201,json:{job_id:jobId}});});
    await page.route("**/api/v1/bridge/config",route=>route.fulfill({json:{...config,processing_provider:provider,processing_transport:transport,synthetic_only:true,personal_input_enabled:false}}));
    await page.route(`**/api/v1/bridge/jobs/${jobId}`,route=>route.fulfill({json:snapshot("leased")}));
    await page.goto("/bridge");
    if(english)await page.getByRole("button",{name:"Switch interface to English"}).click();
    const consent=page.locator(".privacy-check");
    await expect(consent).toContainText(english?"fictional dream":"вымышленный сон");
    await expect(consent).toContainText(english?"I agree to have this text processed for reflection.":"Согласен на обработку текста для разбора.");
    expect((await consent.innerText()).trim().length).toBeLessThan(160);
    await expect(consent).not.toContainText(english?"30 days":"30 дней");
    await expect(consent).not.toContainText(/\bAPI\b/i);
    await expect(page.locator("body")).not.toContainText(/xAI|ChatGPT/i);
    const details=page.locator(".bridge-privacy-details");
    await expect(details).toHaveJSProperty("open",false);
    await expect(details.locator("summary")).toHaveText(english?"About data processing":"Подробнее об обработке данных");
    const dataPolicy=details.locator("p");
    await expect(dataPolicy).not.toBeVisible();
    await details.locator("summary").click();
    await expect(dataPolicy).toBeVisible();
    await expect(details).toContainText(english?/external.*service/i:/внешн.*сервис/i);
    await expect(details).toContainText(english?"up to 30 days":"до 30 дней");
    await expect(details).toContainText(english?/Sonnic.*server|server.*Sonnic/i:/сервер.*Sonnic/i);
    await expect(details).toContainText(english?/backup/i:/резервн/i);
    await expect(details).toContainText(english?/does not store audio/i:/Аудио Sonnic не сохраняет/i);
    await expect(details).not.toContainText(/\bAPI\b/i);
    await expect(page.locator("body")).not.toContainText(/xAI|ChatGPT/i);
    await details.locator("summary").click();
    await expect(dataPolicy).not.toBeVisible();
    const send=page.getByRole("button",{name:english?"Send dream for reflection":"Передать сон на разбор"});
    if(test.info().project.name==="mobile"){
      const bounds=await consent.boundingBox(),button=await send.boundingBox();
      expect(bounds&&button&&button.y-(bounds.y+bounds.height)<220).toBeTruthy();
    }
    await page.getByLabel(english?"Your dream":"Ваш сон",{exact:true}).fill(dreamText);
    await expect(send).toBeDisabled();
    await page.getByRole("checkbox").check();
    await send.click();
    await expect(page.getByRole("heading",{name:english?"The service is reflecting on the dream":"Сервис разбирает сон"})).toBeVisible();
    expect(submitted).toMatchObject({synthetic:true,expected_processing_provider:provider,expected_processing_transport:transport});
    await page.route(`**/api/v1/bridge/jobs/${jobId}`,route=>route.fulfill({json:snapshot("cancelled",{dream_text:null,result:null})}));
    await page.getByRole("button",{name:english?"Delete dream from server":"Удалить сон с сервера"}).click();
    await expect(page.getByRole("status")).toContainText(english?"copies held by processing providers":"Копии у поставщиков обработки");
    await expect(page.locator("body")).not.toContainText(/xAI|ChatGPT/i);
  });
}
}

for (const setup of [
  {name:"missing",processing_provider:undefined,processing_transport:undefined},
  {name:"unknown",processing_provider:"other",processing_transport:"other_api"},
  {name:"mismatched",processing_provider:"xai",processing_transport:"chatgpt_browser"},
]) {
  test(`unknown processing terms prevent consent and submission (${setup.name})`,async({page})=>{
    await mockBase(page);
    await page.route("**/api/v1/bridge/config",route=>route.fulfill({json:{...config,...setup}}));
    let submissions=0;
    await page.route("**/api/v1/bridge/jobs",route=>{submissions++;return route.abort();});
    await page.goto("/bridge");
    await page.getByLabel("Ваш сон",{exact:true}).fill(dreamText);
    await expect(page.getByRole("checkbox")).toBeDisabled();
    await expect(page.getByRole("button",{name:"Передать сон на разбор"})).toBeDisabled();
    await expect(page.locator(".privacy-check")).toContainText("Согласие будет доступно после проверки подключения.");
    await expect(page.locator("body")).not.toContainText(/xAI|ChatGPT/i);
    expect(submissions).toBe(0);
  });
}

test("switching processing providers revokes old consent and preserves the draft",async({page})=>{
  await page.clock.install();await mockBase(page);
  let nextConfig:Record<string,unknown>=config;
  await page.route("**/api/v1/bridge/config",route=>route.fulfill({json:nextConfig}));
  await page.goto("/bridge");await fillDream(page);
  const submit=page.getByRole("button",{name:"Передать сон на разбор"});
  await expect(submit).toBeEnabled();
  nextConfig={...config,processing_provider:"xai",processing_transport:"xai_api"};
  await page.clock.fastForward(11000);
  await expect(page.getByRole("checkbox")).not.toBeChecked();
  await expect(submit).toBeDisabled();
  await expect(page.getByLabel("Ваш сон",{exact:true})).toHaveValue(dreamText);
  await page.getByRole("checkbox").check();
  await expect(submit).toBeEnabled();
});

test("a provider change rejected during submission requires fresh consent without resending",async({page})=>{
  await mockBase(page);
  let submissions=0;
  await page.route("**/api/v1/bridge/jobs",route=>{submissions++;return route.fulfill({status:409,json:{detail:"provider_changed"}});});
  await page.goto("/bridge");await fillDream(page);
  await page.route("**/api/v1/bridge/config",route=>route.fulfill({json:{...config,processing_provider:"xai",processing_transport:"xai_api"}}));
  await page.getByRole("button",{name:"Передать сон на разбор"}).click();
  await expect(page.locator("#bridge-submit-error")).toContainText("Условия обработки изменились");
  await expect(page.locator(".privacy-check")).toContainText("Согласен на обработку текста для разбора.");
  await expect(page.getByRole("checkbox")).not.toBeChecked();
  await expect(page.getByRole("button",{name:"Передать сон на разбор"})).toBeDisabled();
  await expect(page.getByLabel("Ваш сон",{exact:true})).toHaveValue(dreamText);
  expect(submissions).toBe(1);
});

test("xAI service failures display actionable messages without exposing provider diagnostics",async({page})=>{
  await mockBase(page);await restore(page);
  await page.route("**/api/v1/bridge/config",route=>route.fulfill({json:{...config,processing_provider:"xai",processing_transport:"xai_api"}}));
  for(const [code,message] of [
    ["provider_auth","оператору нужно проверить подключение"],
    ["provider_rate_limited","достиг лимита обработки"],
    ["provider_unavailable","временно недоступен"],
    ["provider_credit","пополнить баланс"],
    ["budget_exceeded","Тестовый лимит обработки исчерпан"],
  ]) {
    await page.route(`**/api/v1/bridge/jobs/${jobId}`,route=>route.fulfill({json:snapshot("failed",{error:code})}));
    await page.goto("/bridge");
    await expect(page.locator(".input-card .error")).toContainText(message);
    await expect(page.locator("body")).not.toContainText(/xAI|ChatGPT/i);
  }
});

test("bridge accepts owner dream only after explicit consent", async ({ page }) => {
  await mockBase(page);
  let submitted: unknown;
  await page.route("**/api/v1/bridge/jobs", route => { submitted = route.request().postDataJSON(); return route.fulfill({ status: 201, json: { job_id: jobId } }); });
  await page.route(`**/api/v1/bridge/jobs/${jobId}`, route => route.fulfill({ json: snapshot("queued") }));
  await page.goto("/bridge");
  await expect(page.getByRole("heading", { name: "Расскажите свой сон" })).toBeVisible();
  await page.getByLabel("Ваш сон").fill(dreamText);
  await expect(page.getByRole("button", { name: "Передать сон на разбор" })).toBeDisabled();
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Передать сон на разбор" }).click();
  await expect(page.getByRole("heading", { name: "Сон сохранён и ждёт разбора" })).toBeVisible();
  expect(submitted).toMatchObject({ expected_processing_provider:"chatgpt",expected_processing_transport:"chatgpt_browser",dream: { dream_text: dreamText, locale: "ru-RU", content_language: "ru" } });
});

test("lost create response reuses the idempotency key", async ({ page }) => {
  await mockBase(page);
  const keys: string[] = [];
  await page.route("**/api/v1/bridge/jobs", async route => {
    keys.push(route.request().headers()["idempotency-key"]);
    if (keys.length === 1) return route.fulfill({ status: 503, json: { detail: "connection_failed" } });
    return route.fulfill({ status: 201, json: { job_id: jobId } });
  });
  await page.route(`**/api/v1/bridge/jobs/${jobId}`, route => route.fulfill({ json: snapshot("queued") }));
  await page.goto("/bridge");
  await fillDream(page);
  await page.getByRole("button", { name: "Передать сон на разбор" }).click();
  await expect(page.locator('p[role="alert"]')).toContainText("Не удалось связаться");
  await page.getByRole("button", { name: "Передать сон на разбор" }).click();
  await expect(page.getByRole("heading", { name: "Сон сохранён и ждёт разбора" })).toBeVisible();
  expect(keys).toHaveLength(2);
  expect(keys[1]).toBe(keys[0]);
});

test("estimated wait survives reload, stays honest past 40 seconds and never delays results",async({page})=>{
  await mockBase(page);
  await page.clock.install();
  let completed=false;
  await page.route(`**/api/v1/bridge/jobs/${jobId}`,route=>route.fulfill({json:snapshot(completed?"completed":"leased")}));
  await page.goto("/bridge?job="+jobId);
  await expect(page.getByRole("timer")).toHaveText(/0:(39|40)/);
  await page.clock.fastForward(11000);
  await page.reload();
  await expect(page.getByRole("timer")).toHaveText(/0:2[6789]/);
  await page.clock.fastForward(34000);
  await expect(page.getByRole("timer")).toHaveCount(0);
  await expect(page.locator(".wait-estimate")).toContainText("Нужно чуть больше времени");
  completed=true;
  await page.clock.fastForward(2200);
  await expect(page.locator(".bridge-answer h2")).toHaveText(answer.reflection.title);
  await expect(page.locator(".wait-estimate")).toHaveCount(0);
});

test("queued job completes automatically without handoff or review", async ({ page }) => {
  await mockBase(page); await restore(page);
  let polls = 0;
  await page.route(`**/api/v1/bridge/jobs/${jobId}`, route => route.fulfill({ json: snapshot(++polls < 2 ? "queued" : "completed") }));
  await page.goto("/bridge");
  await expect(page.getByRole("heading", { name: "Сон сохранён и ждёт разбора" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Открыть проект ChatGPT/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Скопировать задание|Принять разбор/ })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Готовый разбор" })).toContainText("Синий попугай у окна");
  await page.reload();
  await expect(page.getByRole("region", { name: "Готовый разбор" })).toBeVisible();
});

test("offline dispatcher prevents new submissions", async ({ page }) => {
  await mockBase(page);
  await page.route("**/api/v1/bridge/config", route => route.fulfill({ json: {...config, processor_connected:false, chatgpt_connected:false, worker_state:"offline"} }));
  await page.goto("/bridge");
  await fillDream(page);
  await expect(page.getByRole("button", { name: "Передать сон на разбор" })).toBeDisabled();
  await expect(page.locator('.mode-banner').getByRole("status")).toContainText("Исполнитель временно недоступен");
  await expect(page.locator('#bridge-submit-help')).toContainText('Перезаписывать сон не нужно');
  await expect(page.getByRole('button', {name:'Передать сон на разбор'})).toHaveAttribute('aria-describedby','bridge-submit-help');
  await page.route("**/api/v1/bridge/config", route => route.fulfill({json: config}));
  await expect(page.getByRole('button', {name:'Передать сон на разбор'})).toBeEnabled({timeout:15000});
  await expect(page.getByLabel('Ваш сон')).toHaveValue(dreamText);
  await expect(page.locator('#bridge-submit-help')).toContainText('Всё готово');
});

for (const english of [false,true]) {
  test(`submit explanation follows trimmed length, consent and readiness (${english?'EN':'RU'})`, async ({page})=>{
    await mockBase(page); await page.goto('/bridge');
    if(english) await page.getByRole('button',{name:'Switch interface to English'}).click();
    const field=page.getByLabel(english?'Your dream':'Ваш сон',{exact:true});
    const button=page.getByRole('button',{name:english?'Send dream for reflection':'Передать сон на разбор'});
    const help=page.locator('#bridge-submit-help');
    await field.fill('   1234567890123456789   ');
    await expect(page.locator('#bridge-limit')).toContainText('19 / 10 000');
    await expect(help).toContainText(english?'Add at least 1 more':'не хватает: 1.');
    await expect(button).toBeDisabled();
    await field.fill('   12345678901234567890   ');
    await expect(help).toContainText(english?'Tick the consent':'Отметьте согласие');
    await expect(button).toBeDisabled();
    await page.getByRole('checkbox').check();
    await expect(help).toContainText(english?'Everything is ready':'Всё готово');
    await expect(button).toBeEnabled();
    await expect(button).toHaveAttribute('aria-describedby','bridge-submit-help');
    await page.getByRole('checkbox').uncheck();
    await expect(help).toContainText(english?'Tick the consent':'Отметьте согласие');
  });
}

test('failed submission shows its error beside the send button on a tall mobile page',async({page})=>{
  await mockBase(page);
  await page.route('**/api/v1/bridge/jobs',route=>route.fulfill({status:503,json:{detail:'connection_failed'}}));
  await page.setViewportSize({width:360,height:740});
  await page.goto('/bridge'); await fillDream(page);
  const button=page.getByRole('button',{name:'Передать сон на разбор'});
  await button.click();
  const error=page.locator('#bridge-submit-error');
  await expect(error).toContainText('Не удалось связаться');
  await expect(button).toHaveAttribute('aria-describedby','bridge-submit-help bridge-submit-error');
  const a=await error.boundingBox(),b=await button.boundingBox();
  expect(a&&b&&Math.abs(b.y-(a.y+a.height))<80).toBeTruthy();
  await expect(page.getByLabel('Ваш сон',{exact:true})).toHaveValue(dreamText);
});

test("short dream response asking for context renders without another submission", async ({ page }) => {
  await mockBase(page); await restore(page);
  const message = "Какое чувство у вас было во сне, когда вы видели чайник на пустой остановке?";
  let submissions = 0;
  await page.route("**/api/v1/bridge/jobs", route => { submissions++; return route.fulfill({ status: 500 }); });
  await page.route(`**/api/v1/bridge/jobs/${jobId}`, route => route.fulfill({ json: snapshot("completed", {
    result: { ...answer, outcome: "needs_context", reflection: null, safe_message: message },
  }) }));
  await page.goto("/bridge");
  await expect(page.getByRole("region", { name: "Готовый разбор" })).toContainText(message);
  await expect(page.locator('.bridge-result-details')).toHaveCount(0);
  await expect(page.locator('.reflection-question')).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Записать другой сон'})).toBeVisible();
  await expect(page.getByRole("button", { name: /Принять разбор|Скопировать задание/ })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("region", { name: "Готовый разбор" })).toContainText(message);
  expect(submissions).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("reflection paragraphs remain readable after reload without resubmission", async ({page})=>{
  await mockBase(page); await restore(page);
  const paragraphs=["В сцене есть возможность действовать, но герой выбирает подождать.","Спокойное ожидание допускает вопрос о собственном темпе; оно не доказывает нерешительность."];
  let submissions=0;
  await page.route("**/api/v1/bridge/jobs",route=>{submissions++;return route.fulfill({status:500});});
  await page.route(`**/api/v1/bridge/jobs/${jobId}`,route=>route.fulfill({json:snapshot("completed",{result:{...answer,reflection:{...answer.reflection,summary:paragraphs.join("\n\n")}}})}));
  await page.goto("/bridge");
  await expect(page.locator(".bridge-summary p")).toHaveText(paragraphs);
  const details=page.locator('.bridge-result-details');
  await expect(details).not.toHaveAttribute('open','');
  await expect(page.locator('.connection')).not.toBeVisible();
  await expect(page.locator('.reflection-question')).toBeVisible();
  await details.locator('summary').click();
  await expect(details).toContainText('синий попугай');
  await expect(details.locator('.connection')).toBeVisible();
  await page.reload();
  await expect(page.locator(".bridge-summary p")).toHaveText(paragraphs);
  expect(submissions).toBe(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test("completed personal job can be physically deleted", async ({ page }) => {
  await mockBase(page); await restore(page);
  let deletes = 0;
  await page.route(`**/api/v1/bridge/jobs/${jobId}`, route => {
    if (route.request().method() === "DELETE") { deletes++; return route.fulfill({ json: snapshot("cancelled",{dream_text:null,result:null}) }); }
    return route.fulfill({ json: snapshot("completed") });
  });
  await page.goto("/bridge");
  const tools=page.locator('.bridge-job-tools');
  await expect(tools).toHaveJSProperty('open',false);
  await expect(page.getByRole("button", { name: "Удалить сон с сервера" })).not.toBeVisible();
  await tools.locator(':scope > summary').click();
  await page.getByRole("button", { name: "Удалить сон с сервера" }).click();
  await expect(page.getByRole("heading", { name: "Сон удалён" })).toBeVisible();
  await expect(page.getByRole("status")).toContainText("Активная запись");
  await expect.poll(() => deletes).toBe(1);
  expect(new URL(page.url()).searchParams.has("job")).toBe(false);
  expect(await page.evaluate(() => sessionStorage.getItem("sonnic.bridge.job"))).toBeNull();
});

test('failed deletion stays visible beside the action after a successful background read and waits for an explicit retry',async({page})=>{
  await page.clock.install();await mockBase(page);await restore(page);
  let deletes=0,reads=0;
  await page.route(`**/api/v1/bridge/jobs/${jobId}`,route=>{
    if(route.request().method()==='DELETE'){
      deletes++;
      return deletes===1?route.fulfill({status:503,json:{detail:'connection_failed'}}):route.fulfill({json:snapshot('cancelled',{dream_text:null,result:null})});
    }
    reads++;
    return route.fulfill({json:snapshot('completed')});
  });
  await page.goto('/bridge');
  const result=page.getByRole('region',{name:'Готовый разбор'}),tools=page.locator('.bridge-job-tools');
  await expect(result).toBeVisible();
  await tools.locator(':scope > summary').click();
  const remove=tools.getByRole('button',{name:'Удалить сон с сервера'}),before=reads;
  await remove.click();
  await expect.poll(()=>reads).toBeGreaterThan(before);
  const error=tools.getByRole('alert');
  await expect(error).toContainText('Не удалось связаться с сервером');
  await expect(remove).toBeEnabled();
  await expect(result).toContainText(answer.reflection.title);
  await tools.locator('.bridge-original > summary').click();
  await expect(tools.locator('.bridge-dream')).toHaveText(dreamText);
  await page.clock.fastForward(20000);
  await expect(error).toBeVisible();
  expect(deletes).toBe(1);
  await remove.click();
  await expect(page.getByRole('heading',{name:'Сон удалён'})).toBeVisible();
  await expect(page.getByRole('status')).toContainText('Активная запись');
  await expect(result).toHaveCount(0);
  await expect(tools).toHaveCount(0);
  expect(deletes).toBe(2);
});

test("English interface persists and submits an English result request", async ({ page }) => {
  await mockBase(page);
  let submitted: any;
  await page.route("**/api/v1/bridge/jobs", route => { submitted=route.request().postDataJSON(); return route.fulfill({status:201,json:{job_id:jobId}}); });
  await page.route(`**/api/v1/bridge/jobs/${jobId}`, route => route.fulfill({json:snapshot("queued")}));
  await page.goto("/bridge");
  await page.getByRole("button", {name:"Switch interface to English"}).click();
  await expect(page.getByRole("heading", {name:"Tell us your dream"})).toBeVisible();
  await page.getByLabel("Your dream").fill("I dreamed that a silver boat waited beside a quiet station.");
  await page.getByRole("checkbox").check();
  await page.getByRole("button", {name:"Send dream for reflection"}).click();
  await expect(page.getByRole("heading", {name:"Dream saved and waiting for reflection"})).toBeVisible();
  expect(submitted.dream.locale).toBe("en-US");
  expect(submitted.dream.content_language).toBe("en");
  await page.reload();
  await expect(page.getByRole("button", {name:"Переключить интерфейс на русский"})).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang","en");
  await expect(page).toHaveTitle("Sonnic — dream reflection");
});

test("expired session offers a fresh start", async ({ page }) => {
  await mockBase(page); await restore(page);
  await page.route(`**/api/v1/bridge/jobs/${jobId}`, route => route.fulfill({ status: 401, json: { detail: "session_required" } }));
  await page.goto("/bridge");
  await expect(page.getByRole("heading", { name: "Задание недоступно" })).toBeVisible();
  await page.getByRole("button", { name: "Записать другой сон" }).click();
  await expect(page.getByRole("heading", { name: "Расскажите свой сон" })).toBeVisible();
});

test("invalid OAuth request never presents an approval action", async ({ page }) => {
  await mockBase(page);
  await page.route("**/api/v1/bridge/oauth/prepare", route => route.fulfill({ status: 400, json: { detail: "invalid_oauth_request" } }));
  await page.goto("/bridge/connect?client_id=unknown");
  await expect(page.locator('p[role="alert"]')).toContainText("Запрос подключения недействителен");
  await expect(page.getByRole("button", { name: "Разрешить доступ к заданию" })).toHaveCount(0);
});

test("new dream clears the previous text, emotion and consent", async ({ page }) => {
  await mockBase(page);
  await page.route(`**/api/v1/bridge/jobs/${jobId}`, route=>route.fulfill({json:snapshot("completed")}));
  await page.goto("/bridge");
  await fillDream(page);
  await page.locator(".bridge-form-options>summary").click();
  await page.getByLabel("Чувство после пробуждения").fill("удивление");
  await page.getByRole("button", {name:"Передать сон на разбор"}).click();
  await expect(page.getByRole("region", {name:"Готовый разбор"})).toBeFocused();
  await page.getByRole("button", {name:"Записать другой сон"}).click();
  await expect(page.getByLabel("Ваш сон",{exact:true})).toHaveValue("");
  await expect(page.getByLabel("Чувство после пробуждения")).toHaveValue("");
  await expect(page.getByRole("checkbox")).not.toBeChecked();
});

test("failed job remains deletable and cannot retry while offline", async ({ page }) => {
  await mockBase(page); await restore(page);
  await page.route("**/api/v1/bridge/config",route=>route.fulfill({json:{...config,processor_connected:false,chatgpt_connected:false,worker_state:"offline"}}));
  await page.route(`**/api/v1/bridge/jobs/${jobId}`,route=>route.fulfill({json:snapshot("failed",{error:"model_limit"})}));
  await page.goto("/bridge");
  await expect(page.getByRole("button",{name:"Повторить обработку"})).toBeDisabled();
  await expect(page.getByRole("button",{name:"Удалить сон с сервера"})).toBeEnabled();
});

test("uncertain submission requires operator review, not another send", async ({ page }) => {
  await mockBase(page); await restore(page);
  await page.route(`**/api/v1/bridge/jobs/${jobId}`,route=>route.fulfill({json:snapshot("failed",{error:"submission_uncertain"})}));
  await page.goto("/bridge");
  await expect(page.getByRole("status")).toContainText("до проверки оператором");
  await expect(page.getByRole("button",{name:"Повторить обработку"})).toHaveCount(0);
});

test("availability failure preserves draft and blocks a stale ready state", async ({ page }) => {
  await page.clock.install();
  await mockBase(page);
  await page.goto("/bridge");
  await fillDream(page);
  await expect(page.getByRole("button",{name:"Передать сон на разбор"})).toBeEnabled();
  await page.route("**/api/v1/bridge/config",route=>route.abort());
  await page.clock.fastForward(11000);
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Не удалось проверить доступность");
  await expect(page.getByRole("button",{name:"Передать сон на разбор"})).toBeDisabled();
  await expect(page.getByLabel("Ваш сон",{exact:true})).toHaveValue(dreamText);
  await page.route("**/api/v1/bridge/config",route=>route.fulfill({json:config}));
  await page.getByRole("button",{name:"Повторить подключение"}).click();
  await expect(page.getByRole("button",{name:"Передать сон на разбор"})).toBeEnabled();
  await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0);
});

test("bridge entry layout, FAQ and narrow-screen result", async ({ page }) => {
  await mockBase(page);
  await page.goto("/bridge");
  await page.getByText("Где сохраняются текст и ответ?",{exact:true}).click();
  const policy=page.getByRole("region",{name:"Вопросы о сервисе"});
  await expect(policy.getByText(/до 30 дней/)).toBeVisible();
  await expect(policy).toContainText(/внешн.*сервис/i);
  await expect(policy).not.toContainText(/\bAPI\b/i);
  await expect(page.locator("body")).not.toContainText(/xAI|ChatGPT/i);
  await page.screenshot({path:`test-results/bridge-entry-${test.info().project.name}.png`,fullPage:true});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  await page.setViewportSize({width:320,height:740});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  await page.route(`**/api/v1/bridge/jobs/${jobId}`,route=>route.fulfill({json:snapshot("completed")}));
  await fillDream(page);
  await page.getByRole("button",{name:"Передать сон на разбор"}).click();
  await expect(page.getByRole("region",{name:"Готовый разбор"})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  await page.screenshot({path:`test-results/bridge-result-${test.info().project.name}.png`,fullPage:true});
});

test("result polling recovers a network loss without resending the dream", async ({page})=>{
  await mockBase(page);await restore(page);
  let reads=0,posts=0;
  await page.route("**/api/v1/bridge/jobs",route=>{posts++;return route.abort();});
  await page.route(`**/api/v1/bridge/jobs/${jobId}`,route=>{
    reads++;
    if(reads===1)return route.fulfill({json:snapshot("leased")});
    if(reads===2)return route.abort();
    return route.fulfill({json:snapshot("completed")});
  });
  await page.goto("/bridge");
  await expect(page.getByRole("region",{name:"Готовый разбор"})).toBeVisible({timeout:12000});
  await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0);
  expect(posts).toBe(0);expect(reads).toBe(3);
});

test("unavailable result polling stops after three retries and supports manual refresh", async ({page})=>{
  await page.clock.install();await mockBase(page);await restore(page);
  let reads=0;
  await page.route(`**/api/v1/bridge/jobs/${jobId}`,route=>{reads++;return route.abort();});
  await page.goto("/bridge");
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Не удалось связаться");
  for(let count=2;count<=4;count++){
    await page.clock.fastForward(9000);
    await expect.poll(()=>reads).toBe(count);
  }
  await page.clock.fastForward(60000);
  expect(reads).toBe(4);
  await page.route(`**/api/v1/bridge/jobs/${jobId}`,route=>route.fulfill({json:snapshot("completed")}));
  await page.getByRole("button",{name:"Обновить статус"}).click();
  await expect(page.getByRole("region",{name:"Готовый разбор"})).toBeVisible();
});


for(const width of [320,360,390,430]) {
  test(`mobile entry keeps writing visible and touch controls readable at ${width}px`,async({page})=>{
    await page.setViewportSize({width,height:844});
    await mockBase(page);
    await page.addInitScript(()=>{(window as any).SpeechRecognition=class {};});
    await page.goto('/bridge');
    const input=page.getByLabel('Ваш сон',{exact:true});
    await expect(input).toBeInViewport();
    const bounds=await input.boundingBox();
    expect(bounds!.y+bounds!.height).toBeLessThan(844);
    const mic=page.getByRole('button',{name:'Наговорить сон'});
    await expect(mic).toBeEnabled();
    expect((await mic.boundingBox())!.height).toBeGreaterThanOrEqual(52);
    expect(await mic.evaluate(el=>parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
    const send=page.getByRole('button',{name:'Передать сон на разбор'});
    expect(await send.evaluate(el=>parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(18);
    expect((await send.boundingBox())!.height).toBeGreaterThanOrEqual(56);
    await expect(page.locator('.bridge-form-options')).toHaveJSProperty('open',false);
    await page.locator('.bridge-form-options>summary').click();
    await expect(page.getByLabel('Чувство после пробуждения')).toBeVisible();
    await expect(page.getByLabel('Язык результата')).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await page.locator('.bridge-form-options>summary').click();
    await page.screenshot({path:`test-results/mobile-entry-${width}-${test.info().project.name}.png`,fullPage:true});
  });
}

test('completed answer replaces the waiting screen and scrolls into view despite a long original dream',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  await mockBase(page);
  let state='leased',submissions=0;
  const longDream=dreamText.repeat(110);
  await page.route('**/api/v1/bridge/jobs',route=>{submissions++;return route.fulfill({status:201,json:{job_id:jobId}});});
  await page.route(`**/api/v1/bridge/jobs/${jobId}`,route=>route.fulfill({json:snapshot(state,{dream_text:longDream})}));
  await page.goto('/bridge');await fillDream(page);
  await page.getByRole('button',{name:'Передать сон на разбор'}).click();
  await expect(page.getByRole('heading',{name:'ChatGPT готовит разбор'})).toHaveCount(0);
  await expect(page.locator('.bridge-progress')).toBeVisible();
  await expect(page.locator('.bridge-original')).toHaveJSProperty('open',false);
  await page.locator('.bridge-original>summary').click();
  await page.locator('.bridge-actions').scrollIntoViewIfNeeded();
  state='completed';
  const result=page.getByRole('region',{name:'Готовый разбор'});
  await expect(result).toBeFocused();
  await expect(result.getByRole('heading',{name:'Ваш разбор',exact:true})).toBeInViewport();
  await expect(result.locator('.bridge-summary')).toBeInViewport();
  await expect(page.locator('.bridge-progress')).toHaveCount(0);
  await expect(page.locator('.bridge-original')).toHaveJSProperty('open',false);
  expect(await result.evaluate(el=>Boolean(el.compareDocumentPosition(document.querySelector('.bridge-job-card')!)&Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true);
  await page.screenshot({path:`test-results/mobile-ready-${test.info().project.name}.png`,fullPage:true});
  await page.reload();
  await expect(result).toBeFocused();
  await expect(result.getByRole('heading',{name:'Ваш разбор',exact:true})).toBeInViewport();
  expect(submissions).toBe(1);
});

for(const width of [320,360,390,430])for(const english of [false,true]) {
  test(`completed mobile reflection has a clear next step without starting another generation (${width}px, ${english?'EN':'RU'})`,async({page})=>{
    await page.setViewportSize({width,height:844});
    await mockBase(page);await restore(page);
    await page.addInitScript(lang=>localStorage.setItem('sonnic.bridge.uiLocale',lang),english?'en':'ru');
    let writes=0;
    page.on('request',request=>{if(new URL(request.url()).pathname.startsWith('/api/v1/')&&!['GET','HEAD'].includes(request.method()))writes++;});
    await page.route('**/api/v1/bridge/config',route=>route.fulfill({json:{...config,processing_provider:'xai',processing_transport:'xai_api',synthetic_only:true,personal_input_enabled:false}}));
    const localized=english?{...answer,locale:'en-US',data_class:'synthetic',reflection:{title:'The blue parrot by the window',summary:'The bird waits beside an open window. The scene leaves space to notice whether waiting feels reassuring or restrictive; your own associations can change the meaning.',key_connection:'The open window offers a possible direction, while the bird remains still.',reflection_question:'Did the waiting bird feel calm or confined?',symbols:[{label:'Blue parrot',evidence:'a blue parrot'}]}}:{...answer,data_class:'synthetic'};
    await page.route(`**/api/v1/bridge/jobs/${jobId}`,route=>route.fulfill({json:snapshot('completed',{data_class:'synthetic',result:localized})}));
    await page.goto('/bridge');
    const result=page.getByRole('region',{name:english?'Completed reflection':'Готовый разбор'});
    await expect(result).toBeFocused();
    await expect(result.getByRole('heading',{name:english?'Your reflection':'Ваш разбор',exact:true})).toBeInViewport();
    await expect(result.getByText(english?'A question for yourself':'Вопрос к себе',{exact:true})).toBeVisible();
    await expect(result).toContainText(english?'There is no need to reply on this page.':'Можно просто ответить себе.');
    await expect(result.getByRole('textbox')).toHaveCount(0);
    const details=page.locator('.bridge-result-details'),summary=details.locator(':scope > summary');
    await expect(details).toHaveJSProperty('open',false);
    await expect(summary).toHaveAccessibleName(english?'Explore the dream details':'Посмотреть связь образов');
    await expect(details.locator('.connection')).not.toBeVisible();
    await summary.scrollIntoViewIfNeeded();
    expect((await summary.boundingBox())!.height).toBeGreaterThanOrEqual(52);
    expect(await summary.evaluate(el=>parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
    await summary.focus();await page.keyboard.press('Enter');
    await expect(details).toHaveJSProperty('open',true);
    await expect(details.locator('.connection')).toContainText(localized.reflection.key_connection);
    await expect(details.locator('.symbols')).toContainText(localized.reflection.symbols[0].evidence);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await page.screenshot({path:`test-results/result-flow-open-${english?'en':'ru'}-${width}-${test.info().project.name}.png`,fullPage:true});
    await summary.focus();await page.keyboard.press('Space');
    await expect(details).toHaveJSProperty('open',false);
    const tools=page.locator('.bridge-job-tools');
    await expect(tools).toHaveJSProperty('open',false);
    const remove=page.getByRole('button',{name:english?'Delete dream from server':'Удалить сон с сервера'});
    await expect(remove).not.toBeVisible();
    await tools.locator(':scope > summary').click();
    await expect(remove).toBeEnabled();
    await page.locator('.bridge-original > summary').click();
    await expect(page.locator('.bridge-original .bridge-dream')).toHaveText(dreamText);
    const help=page.locator('.bridge-completed-help');
    await expect(help).toHaveJSProperty('open',false);
    await expect(page.locator('.bridge-faq')).not.toBeVisible();
    await page.getByRole('link',{name:english?'How it works':'Как это работает',exact:true}).click();
    await expect(help).toHaveJSProperty('open',true);
    await expect(page.locator('#how-it-works')).toBeInViewport();
    await expect(page.getByRole('button',{name:english?'Record another dream':'Записать другой сон'})).toBeVisible();
    expect(writes).toBe(0);
    await page.reload();
    await expect(result).toBeFocused();
    await expect(details).toHaveJSProperty('open',false);
    await expect(tools).toHaveJSProperty('open',false);
    await expect(help).toHaveJSProperty('open',false);
    expect(writes).toBe(0);
  });
}

for(const english of [false,true]) {
  test(`mobile glass disclosures keep labels readable and support the keyboard (${english?'EN':'RU'})`,async({page})=>{
    await page.setViewportSize({width:320,height:844});
    await mockBase(page);
    await page.goto('/bridge');
    if(english)await page.getByRole('button',{name:'Switch interface to English'}).click();
    const item=page.locator('.bridge-faq details').first();
    const summary=item.locator('summary');
    await expect(summary).toHaveAccessibleName(english?'How long does a response take?':'Сколько ждать ответ?');
    await summary.focus();await page.keyboard.press('Enter');
    await expect(item).toHaveJSProperty('open',true);
    await expect(item.locator('p')).toBeVisible();
    const label=await summary.locator('.bridge-disclosure-label').boundingBox();
    const icon=await summary.locator('.bridge-disclosure-icon').boundingBox();
    expect(icon!.x-(label!.x+label!.width)).toBeGreaterThanOrEqual(12);
    await expect(summary.locator('svg')).toHaveAttribute('aria-hidden','true');
    await page.keyboard.press('Space');
    await expect(item).toHaveJSProperty('open',false);
    await expect(item.locator('p')).not.toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await page.locator('.bridge-about').screenshot({path:`test-results/glass-how-${english?'en':'ru'}-${test.info().project.name}.png`});
    await page.locator('.bridge-faq').screenshot({path:`test-results/glass-faq-${english?'en':'ru'}-${test.info().project.name}.png`});
  });
}

for(const width of [320,360,390,430]){
  test(`dictation to insight and local postcard at ${width}px`,async({page})=>{
    await page.setViewportSize({width,height:844});
    await page.emulateMedia({reducedMotion:"reduce"});
    await mockBase(page);
    const story="Я опоздал на поезд и почувствовал облегчение.";
    await page.addInitScript(text=>{
      class Speech {
        onstart?:()=>void;
        onaudiostart?:()=>void;
        onresult?:(event:unknown)=>void;
        onend?:()=>void;
        start(){this.onstart?.();this.onaudiostart?.();}
        stop(){this.onresult?.({results:[{isFinal:true,0:{transcript:text}}]});this.onend?.();}
        abort(){this.onend?.();}
      }
      Object.defineProperty(window,"SpeechRecognition",{value:Speech});
    },story);
    const example={...answer,reflection:{
      title:"Когда можно больше не спешить",
      summary:"Возможно, вам хочется передышки, которую трудно разрешить себе самому. Подсказка здесь — облегчение после опоздания. Когда поезд уже ушёл, можно перестать торопиться без необходимости решать, стоит ли ехать. Похожее чувство бывает, когда кто-то отменяет встречу, от которой вы сами не решались отказаться.",
      key_connection:"Если легче стало именно в момент, когда вы перестали бежать, дело может быть в усталости от спешки. Если обрадовала отмена поездки, стоит присмотреться к самой цели.",
      reflection_question:"Что вас больше обрадовало — конец спешки или отмена поездки?",
      symbols:[{label:"Облегчение",evidence:"почувствовал облегчение"}]
    }};
    let complete=false,sends=0;
    await page.route("**/api/v1/bridge/jobs",route=>{
      sends++;
      expect(route.request().postDataJSON().dream.dream_text).toBe(story);
      return route.fulfill({status:201,json:{job_id:jobId}});
    });
    await page.route(`**/api/v1/bridge/jobs/${jobId}`,route=>route.fulfill({json:snapshot(complete?"completed":"leased",{dream_text:story,result:complete?example:null})}));
    await page.goto("/bridge");
    const shot=async(name:string)=>{
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
      await page.screenshot({path:`test-results/flow-${width}-${name}-${test.info().project.name}.png`,scale:"css"});
    };
    await expect(page.getByRole("checkbox")).toBeEnabled();
    await expect(page.locator(".primary")).toBeInViewport({ratio:1});
    await expect(page.locator(".voice-language select")).not.toBeVisible();
    expect((await page.locator(".brand-moon").boundingBox())!.width).toBeGreaterThanOrEqual(34);
    const orb=await page.locator(".mic-orb").boundingBox();
    expect(orb!.x).toBeGreaterThan(width*.66);
    await expect(page.locator(".mic-orb")).toHaveCSS("animation-name","none");
    await shot("entry");
    await page.locator(".mic-button").click();
    await expect(page.locator(".recording")).toBeEnabled();
    await expect(page.locator(".mic-wave")).toBeVisible();
    expect((await page.locator(".recording").boundingBox())!.x).toBeGreaterThan((await page.locator(".voice-controls .text-button").boundingBox())!.x);
    await shot("voice");
    await page.locator(".recording").click();
    await expect(page.locator("#bridge-dream")).toHaveValue(story);
    await page.getByRole("checkbox").check();
    await page.locator(".primary").click();
    await expect(page.locator(".bridge-progress")).toBeVisible();
    await shot("waiting");
    complete=true;
    await expect(page.locator(".bridge-result")).toBeFocused();
    await expect(page.locator(".bridge-summary")).toBeInViewport();
    await shot("answer");
    await page.locator(".dream-print summary").click();
    const canvas=page.locator(".dream-print canvas");
    await expect.poll(()=>canvas.evaluate((el:HTMLCanvasElement)=>el.getContext("2d")!.getImageData(0,0,1,1).data[3])).toBe(255);
    await canvas.screenshot({path:`test-results/print-${width}-${test.info().project.name}.png`,scale:"css"});
    const downloaded=page.waitForEvent("download");
    await page.locator(".dream-print button").click();
    expect((await downloaded).suggestedFilename()).toBe("sonnic.png");
    expect(sends).toBe(1);
  });
}

for(const width of [320,360,390,430]){
  test(`journal, feedback and preview require no additional submission at ${width}px`,async({page})=>{
    await page.setViewportSize({width,height:844});
    await mockBase(page);
    let writes=0;
    page.on("request",r=>{if(r.method()==="POST")writes++});
    await page.goto("/bridge");
    await page.locator(".reading-example summary").click();
    await expect(page.locator(".reading-example")).toContainText("опоздал");
    await page.evaluate(id=>sessionStorage.setItem("sonnic.bridge.job",id),jobId);
    const reading={connection:answer.reflection.key_connection+" Важная связь",alternative:"Другой взгляд",practice:"Наблюдение"};
    await page.route(`**/api/v1/bridge/jobs/${jobId}`,route=>route.fulfill({json:snapshot("completed",{result:{...answer,offer:{mode:"preview",reading}}})}));
    await page.reload();
    await expect(page.locator(".bridge-result")).toBeFocused();
    expect(page.url()).not.toContain(jobId);
    await page.locator(".full-reading summary").click();
    await expect(page.locator(".full-reading")).toContainText(reading.alternative);
    await expect(page.locator(".full-reading")).toContainText("Важная связь");
    await expect(page.locator(".full-reading")).not.toContainText(answer.reflection.key_connection);
    await page.getByText("Откликнулось",{exact:true}).click();
    await expect(page.locator(".reading-vote")).toContainText("Спасибо");
    expect(await page.evaluate(()=>JSON.stringify(localStorage))).not.toContain(dreamText);
    await page.getByText("Сохранить на этом устройстве",{exact:true}).click();
    await expect(page.locator(".journal-list")).toHaveCount(1);
    await page.getByRole("button",{name:"Записать другой сон"}).click();
    await page.reload();
    await page.locator(".journal-list>summary").click();
    await page.locator(".journal-list details summary").click();
    await expect(page.locator(".journal-list")).toContainText(dreamText);
    await expect(page.locator(".journal-list")).toContainText(reading.alternative);
    await expect(page.locator(".journal-list")).toContainText(reading.practice);
    await expect(page.locator(".journal-list")).toContainText("Важная связь");
    expect((await page.locator(".journal-list").innerText()).split(answer.reflection.key_connection)).toHaveLength(2);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await page.locator(".journal-list").screenshot({path:`test-results/journal-${width}-${test.info().project.name}.png`,scale:"css"});
    await page.getByText("Удалить из дневника",{exact:true}).click();
    await page.getByText("Подтвердить удаление",{exact:true}).click();
    await expect(page.locator(".journal-list")).toHaveCount(0);
    expect(await page.evaluate(()=>JSON.stringify(localStorage))).not.toContain(dreamText);
    expect(writes).toBe(0);
  });
}

test("test checkout only unlocks the full reading after the server refresh",async({page})=>{
  await mockBase(page);await restore(page);
  let paid=false,created=0;
  const path=`**/api/v1/bridge/jobs/${jobId}`;
  await page.route(path,route=>route.fulfill({json:snapshot("completed",{data_class:"synthetic",result:{...answer,data_class:"synthetic",offer:paid?
    {mode:"sandbox",status:"succeeded",reading:{connection:"Уникальная связь",alternative:"Вторая гипотеза",practice:"Вспомните цвет."}}:
    {mode:"sandbox",status:"available",rub:139}}})}));
  await page.route(path+"/checkout",route=>{
    created++;paid=true;
    return route.fulfill({json:{status:"succeeded"}});
  });
  await page.goto("/bridge");
  await expect(page.locator(".full-reading")).toContainText("без списания");
  await expect(page.locator("body")).not.toContainText("Уникальная связь");
  await expect(page.getByRole("button",{name:/СБП/})).toBeVisible();
  await page.getByRole("button",{name:/Тестовая оплата/}).click();
  await page.locator(".full-reading summary").click();
  await expect(page.locator(".full-reading")).toContainText("Уникальная связь");
  await page.reload();
  await expect(page.locator(".full-reading summary")).toBeVisible();
  expect(created).toBe(1);
});

test("only editorial public routes in sitemap, still private during beta",async({page,request})=>{
  const xml=await (await request.get("/sitemap.xml")).text();
  const links=Array.from(xml.matchAll(/<loc>https:\/\/sonrazbor.ru(.*?)<\/loc>/g),m=>m[1]);
  expect(links).toHaveLength(21);
  await page.goto("/sny");
  await expect(page.locator("ul a")).toHaveCount(20);
  for(const slug of ["byvshiy","dom","voda"]){
    const path="/sny/"+slug;
    await page.goto(path);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href","https://sonrazbor.ru"+path);
    await expect(page.locator("article section").nth(1)).toBeVisible();
    await expect(page.getByRole("heading",{name:"Как разобрать свой сон"})).toBeVisible();
    await expect(page.locator(".library-start")).toHaveAttribute("href","/bridge?utm_source=library");
    const related=await page.locator("aside a").evaluateAll(nodes=>nodes.map(el=>el.getAttribute("href")));
    expect(related.length).toBeGreaterThan(0);
    for (const href of related){
      expect(href).not.toBe(path);
      expect(links).toContain(href);
    }
  }
  for(const path of links){
    expect(path).toMatch(/^\/sny(\/[a-z-]+)?$/);
    const res=await request.get(path);
    expect(res.status()).toBe(200);
    expect(await res.text()).toContain("noindex");
  }
  for(const width of [320,360,390,430]){
    await page.setViewportSize({width,height:844});
    await page.goto("/sny/voda");
    await expect(page.locator("h1")).toHaveText("К чему снится вода?");
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await page.screenshot({path:`test-results/topic-${width}-${test.info().project.name}.png`,scale:"css"});
  }
});

test("dictation perimeter keeps moving after five seconds, with a still label",async({page})=>{
  await mockBase(page);
  await page.addInitScript(()=>{(window as any).SpeechRecognition=class {};});
  await page.setViewportSize({width:390,height:844});
  await page.emulateMedia({reducedMotion:"no-preference"});
  await page.goto("/bridge");
  const button=page.locator(".mic-start");
  await expect(button).toBeEnabled();
  const track=button.locator(".mic-track"),label=button.locator("span").last();
  await expect(track).toBeVisible();
  expect((await track.boundingBox())!.width).toBeGreaterThan((await button.boundingBox())!.width-10);
  const position=await label.boundingBox();
  const segment=track.locator("[stroke-dasharray]").first();
  await expect.poll(()=>segment.evaluate(el=>Number(el.getAnimations()[0]?.currentTime)),{timeout:10000}).toBeGreaterThan(5500);
  const offset=()=>segment.evaluate(el=>getComputedStyle(el).strokeDashoffset);
  const previous=await offset();
  await expect.poll(offset).not.toBe(previous);
  expect(await label.boundingBox()).toEqual(position);
  await page.emulateMedia({reducedMotion:"reduce"});
  await expect(track).toBeHidden();
  await expect(button).toBeEnabled();
});
