import assert from 'node:assert/strict';

export async function saveStudioAcceptanceCreativeWork(page, base, title) {
  await page.getByRole('textbox',{name:'Movie title',exact:true}).fill(title);
  await page.getByRole('button',{name:'Save movie title',exact:true}).click();
  await page.getByText('Movie title saved.',{exact:true}).waitFor();
  const save=async action=>{
    const saved=page.waitForResponse(response=>response.url()===base+'/studio/film-development'&&
      response.request().method()==='POST');
    const [response]=await Promise.all([saved,action()]);
    assert.equal((await response.json()).ok,true);
    await page.getByText('Film development saved.',{exact:true}).waitFor();
  };
  for(const text of ['The keeper finds the letter','The keeper climbs the lantern stairs']){
    await page.getByRole('textbox',{name:'New scene',exact:true}).fill(text);
    await save(()=>page.getByRole('button',{name:'Create scene',exact:true}).click());
  }
  await save(()=>page.getByRole('button',{name:'Move scene 2 up',exact:true}).click());
  await page.getByRole('textbox',{name:'Screenplay draft',exact:true}).fill('INT. LIGHTHOUSE - NIGHT');
  await save(()=>page.getByRole('button',{name:'Save script',exact:true}).click());
  await page.getByRole('textbox',{name:'Decision to approve',exact:true}).fill('Keep the letter unsigned');
  await save(()=>page.getByRole('button',{name:'Approve and save',exact:true}).click());
  await save(()=>page.getByRole('region',{name:'Film development progression',exact:true})
    .getByRole('combobox').selectOption('Script'));
}

export function assertStudioAcceptanceCreativeWork(state) {
  assert.deepEqual(state.scenes.map(scene=>scene.text),
    ['The keeper climbs the lantern stairs','The keeper finds the letter']);
  assert.equal(state.development.script,'INT. LIGHTHOUSE - NIGHT');
  assert.equal(state.development.stage,'Script');
  assert.deepEqual(state.development.approvals.map(({text,withdrawn})=>[text,Boolean(withdrawn)]),
    [['Keep the letter unsigned',false]]);
}
