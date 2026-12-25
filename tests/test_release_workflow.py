"""Check reusable workflow wiring and exercise the publisher with a fake GitHub API."""
import json
from pathlib import Path
import shutil
import subprocess
import unittest
import yaml

WORKFLOWS = Path(__file__).resolve().parents[1] / '.github/workflows'


class ReleaseWorkflowContractTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.debian = yaml.safe_load((WORKFLOWS / 'debian.yml').read_text(encoding='utf-8'))
        cls.release = yaml.safe_load((WORKFLOWS / 'release.yml').read_text(encoding='utf-8'))

    def test_debian_runs_independent_gates_before_packaging(self):
        jobs = self.debian['jobs']
        gates = {'browser', 'management', 'rust-build'}
        for name in gates:
            self.assertFalse(jobs[name].get('needs'), name)
        package = jobs['package']
        self.assertEqual(set(package['needs']), gates)
        self.assertNotIn('if', package)
        self.assertEqual(jobs['rust-build']['container'], 'rust:bookworm')

    def test_reusable_inputs_and_release_artifact_match_publisher(self):
        call = self.debian['on']['workflow_call']
        self.assertEqual(call['inputs'], {
            'source_ref': {'required': True, 'type': 'string'},
            'version': {'required': True, 'type': 'string'},
        })
        release = self.release['jobs']
        self.assertEqual(release['build']['uses'], './.github/workflows/debian.yml')
        self.assertEqual(release['build']['with'], {
            'source_ref': '${{ inputs.commit }}', 'version': '${{ inputs.version }}',
        })
        package = self.debian['jobs']['package']['steps']
        upload, = (step['with'] for step in package if step.get('uses') == 'actions/upload-artifact@v4')
        download, = (step['with'] for step in release['publish']['steps']
                     if step.get('uses') == 'actions/download-artifact@v4')
        self.assertEqual(release['publish']['needs'], 'build')
        self.assertEqual(upload['name'], 'lovestgateway-debian-amd64')
        self.assertEqual(download['name'], upload['name'])

    def test_package_uses_rust_artifact_and_release_skips_target_cache(self):
        rust, package = (self.debian['jobs'][name]['steps'] for name in ['rust-build', 'package'])
        upload, = (step['with'] for step in rust if step.get('uses') == 'actions/upload-artifact@v4')
        download, = (step['with'] for step in package if step.get('uses') == 'actions/download-artifact@v4')
        self.assertEqual(upload['path'], 'sniffbox/target/x86_64-unknown-linux-musl/release/sniffbox')
        commands = [step.get('run', '') for step in rust]
        self.assertIn('bash build.sh', commands)
        self.assertIn('python3 scripts/verify-failover-fixture.py --binary ' + upload['path'], commands)
        self.assertEqual(download['name'], upload['name'])
        self.assertEqual(package[0]['with']['ref'], '${{ needs.rust-build.outputs.sha }}')
        target_cache, = (step for step in rust if step.get('uses') == 'actions/cache@v4'
                         and step['with']['path'] == 'sniffbox/target')
        self.assertEqual(target_cache['if'], '${{ !inputs.source_ref && !inputs.version }}')


@unittest.skipUnless(shutil.which('node'), 'Node is required to exercise the workflow publisher')
class ReleaseWorkflowTests(unittest.TestCase):
    def test_drafts_tags_upload_failure_and_success(self):
        workflow = yaml.safe_load((WORKFLOWS / 'release.yml').read_text(encoding='utf-8'))
        script = workflow['jobs']['publish']['steps'][-1]['with']['script']
        harness = r'''
const assert=require('node:assert/strict'),crypto=require('node:crypto');
const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
const publish=new AsyncFunction('require','github','context','core','process',SCRIPT);
async function run({existing=[],tagSha='a'.repeat(40),badDigest=false,publishFlag='true'}={}){
  const calls=[];
  const manifest={assets:{'archive.tar.gz':{}},upstream:{reviewed_head:'b'.repeat(40)}};
  const readFileSync=(path,encoding)=>path.endsWith('release-manifest.json')?JSON.stringify(manifest):encoding?'Release notes':Buffer.from('fixture');
  const github={paginate:async()=>existing,rest:{repos:{
    listReleases:()=>{},
    createRelease:async input=>{assert.equal(input.draft,true);assert.equal(input.body,'Release notes');calls.push('create-draft');return {data:{id:1,html_url:'https://example.invalid/release'}};},
    uploadReleaseAsset:async input=>{calls.push('upload');return {data:{size:input.data.length,digest:badDigest?'wrong':'sha256:'+crypto.createHash('sha256').update(input.data).digest('hex')}};},
    updateRelease:async input=>{assert.equal(input.draft,false);calls.push('publish');}
  },git:{getRef:async()=>({data:{object:{type:'commit',sha:tagSha}}}),createRef:async()=>{calls.push('tag');}}}};
  const summary={addLink(){return this},addRaw(){return this},write(){}};
  let error;
  try{await publish(name=>name==='fs'?{readFileSync}:require(name),github,{repo:{owner:'fixture',repo:'fixture'}},{summary},{env:{VERSION:'1.2.3',COMMIT:'a'.repeat(40),PUBLISH:publishFlag}});}
  catch(value){error=value;}
  return {calls,error};
}
(async()=>{
  for(const draft of [true,false]){
    const result=await run({existing:[{tag_name:'v1.2.3',draft}]});
    assert.match(result.error.message,/already exists/);assert.deepEqual(result.calls,[]);
  }
  const wrong=await run({tagSha:'c'.repeat(40)});assert.match(wrong.error.message,/points elsewhere/);assert.deepEqual(wrong.calls,[]);
  const failed=await run({badDigest:true});assert.match(failed.error.message,/mismatch/);assert.deepEqual(failed.calls,['create-draft','upload']);
  const draft=await run({publishFlag:'false'});assert.equal(draft.error,undefined);assert.deepEqual(draft.calls,['create-draft','upload','upload']);
  const success=await run();assert.equal(success.error,undefined);assert.deepEqual(success.calls,['create-draft','upload','upload','publish']);
})().catch(error=>{console.error(error);process.exitCode=1});
'''
        result = subprocess.run(['node', '-'], input='const SCRIPT=' + json.dumps(script) + ';\n' + harness,
                                text=True, capture_output=True, timeout=30)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)


if __name__ == '__main__': unittest.main()
