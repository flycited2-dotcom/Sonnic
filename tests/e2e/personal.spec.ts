import {test, expect} from "@playwright/test";

for (const width of [320,360,390,430]) {
  test("early paste survives hydration and private submission "+width, async ({page})=>{
    await page.setViewportSize({width,height:820});
    const story="На станции я отпускаю руку брата и сажусь в поезд.";
    let ready!:()=>void;
    const wait=new Promise<void>(resolve=>{ready=resolve});
    await page.route("**/_next/static/**/*.js*",async r=>{await wait;await r.continue()});
    const jobs:Record<string,unknown>[]=[];
    await page.route("**/api/v1/**",r=>{
      const path=new URL(r.request().url()).pathname;
      if(path.endsWith("/config"))return r.fulfill({json:{processing_provider:"openai",processing_transport:"openai_api",synthetic_only:false,personal_input_enabled:true,processor_connected:true,automatic_dispatch:true,cases:[]}});
      if(path.endsWith("/guest")){
        expect(r.request().postDataJSON().attribution.source).toBe("max");
        return r.fulfill({json:{}});
      }
      if(path.endsWith("/jobs")){
        jobs.push(r.request().postDataJSON());
        return r.fulfill({status:429,json:{detail:"rate_limited"}});
      }
      return r.abort();
    });
    await page.goto("/bridge?utm_source=max",{waitUntil:"commit"});
    try{await page.locator("textarea").first().fill(story)}finally{ready()}
    await expect(page.locator(".privacy-check")).toContainText("внешнему сервису");
    await expect(page.locator("textarea").first()).toHaveValue(story);
    await expect(page.locator("#bridge-limit")).toContainText(String(story.length));
    const send=page.getByRole("button",{name:"Передать сон на разбор"});
    await expect(send).toBeDisabled();
    await page.getByRole("checkbox").check();
    await send.click();
    await expect(page.locator("#bridge-submit-error")).toContainText("Попробуйте позже");
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({personal_consent:"openai-2026-12",synthetic:false,dream:{dream_text:story}});
    await expect(page.locator("textarea").first()).toHaveValue(story);
    expect(await page.evaluate(()=>JSON.stringify(localStorage))).not.toContain(story);
  });
}
