/* Drive the visible appearance control (segmented selector or compact toggle). */
const assert=require('node:assert/strict');
async function setAppearance(page,value){
  assert.ok(['system','light','dark'].includes(value));
  const seg=page.locator(`#shell-appearance button[data-theme-value="${value}"]`);
  if(await seg.isVisible()){
    await seg.click();
    assert.equal(await seg.getAttribute('aria-pressed'),'true','segmented appearance control must activate the requested mode');
    return;
  }
  const choice=page.locator('#shell-theme');
  for(let turn=0;turn<3;turn++){
    if(await choice.getAttribute('data-theme-choice')===value)return;
    await choice.click();
  }
  assert.equal(await choice.getAttribute('data-theme-choice'),value,'appearance cycle must reach the requested mode');
}
module.exports={setAppearance};
