from copy import deepcopy
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import PropertyMock, patch
sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'integration'))
from mihomo_reload import GROUP_TYPES, observed_rules, plan, policy_candidate, rule_rows, reload_verified
from manage_common import ManagementError

BASE = {'mode': 'rule', 'dns': {'enable': False},
        'proxies': [{'name':'Fixture','type':'socks5','server':'127.0.0.1','port':9000,'password':'old'}],
        'proxy-groups': [{'name':'MAIN','type':'select','proxies':['Fixture','DIRECT']}], 'rules':['MATCH,MAIN']}

class Controller:
    def __init__(self):
        self.doc=deepcopy(BASE);self.mode='global';self.selected='DIRECT';self.calls=[];self.peer=(123,'456');self.ignore=False;self.changed=False
    def request(self, method, path, body=None):
        self.calls.append((method,path,body))
        if path=='/configs' and method=='GET':result={'mode':self.mode}
        elif path.startswith('/configs?'):
            if not self.ignore:self.doc=json.loads(body['payload']);self.selected='Fixture'
            if self.changed:self.peer=(999,'999')
            result=None
        elif path=='/proxies':
            group = self.doc['proxy-groups'][0]
            result = {'proxies': {group['name']: {'type':'Selector','all':group['proxies'],'now':self.selected}}}
        elif path.startswith('/proxies/'):
            self.selected=body['name'];result=None
        elif path=='/rules':result={'rules':[{'type':kind,'payload':payload,'proxy':proxy} for kind,payload,proxy in rule_rows(self.doc)]}
        else:result={'version':'fixture'}
        return result,self.peer

class ReloadTests(unittest.TestCase):
    def candidate(self):
        document=deepcopy(BASE);document['rules'].insert(0,'DOMAIN,blocked.example,REJECT');return document
    def test_managed_rules_use_physical_snapshot_without_widening_other_changes(self):
        from clash_ppsub import apply_features, feature_options
        variants = [{}, {'global_monitor': {'enable': True}}, {'restart_cron': {'enable': True, 'hour': 4}},
                    {'shadowsocks_in': {'enable': True, 'cipher': 'aes-128-gcm', 'password': 'fixture-listener-password'}},
                    {'node-groups': [{'name': 'MAIN', 'smart': True}]}]
        for config in variants:
            features = feature_options(config)
            before = apply_features(BASE, features)
            after = apply_features(self.candidate(), features)
            result, update = policy_candidate(BASE, after, features, features, before)
            self.assertTrue(result['eligible'], config)
            self.assertEqual(update['before'], before)
            self.assertEqual(update['after'], after)
            changed = deepcopy(before); changed['listeners'] = [{'name': 'outside-change'}]
            self.assertFalse(policy_candidate(BASE, after, features, features, changed)[0]['eligible'])
            self.assertFalse(policy_candidate(BASE, after, features, {}, before)[0]['eligible'])
            if before.get('x-ppgw-features'):
                changed = deepcopy(after); changed['proxy-groups'][0]['proxies'].reverse()
                self.assertFalse(plan(before, changed)['eligible'])
        features = feature_options({'node-groups': [{'name': 'MAIN', 'use_pre_proxy': True, 'pre_proxy_group': 'DIRECT'}]})
        result, update = policy_candidate(BASE, apply_features(self.candidate(), features), features, features, apply_features(BASE, features))
        self.assertFalse(result['eligible']); self.assertIsNone(update)
    def test_static_policy_allowlist_rejects_providers_credentials_network_and_unknown_rules(self):
        after=self.candidate();self.assertTrue(plan(BASE,after)['eligible'])
        for key,value in [('secret','new'),('proxies',[]),('dns',{'enable':True}),('listeners',[{}]),('x-ppgw-features',{})]:
            changed=deepcopy(after);changed[key]=value;self.assertFalse(plan(BASE,changed)['eligible'],key)
        for key in ['proxy-providers','rule-providers','sub-rules']:
            previous=deepcopy(BASE);previous[key]={'fixture':{}};changed=deepcopy(after);changed[key]=previous[key];self.assertFalse(plan(previous,changed)['eligible'])
        for rule in ['RULE-SET,provider,MAIN','GEOIP,CN,DIRECT','AND,((NETWORK,TCP)),DIRECT']:
            after['rules']=[rule];self.assertFalse(plan(BASE,after)['eligible'])
    def test_acceptance_reads_actual_rules_and_preserves_mode_and_manual_selection(self):
        controller=Controller();events=[]
        result=reload_verified(BASE,self.candidate(),controller,lambda doc:events.append(('validate',deepcopy(doc))),lambda doc:events.append(('persist',deepcopy(doc))))
        self.assertEqual([event[0] for event in events],['validate','persist']);self.assertEqual(events[-1][1]['mode'],'global');self.assertEqual(controller.selected,'DIRECT');self.assertEqual(result['method'],'mihomo_reload');self.assertEqual(result['connection_continuity'],'not_measured')
        self.assertEqual(len([call for call in controller.calls if call[0]=='PUT' and call[1].startswith('/configs?')]),1)
    def test_controller_rule_names_normalize_ipv6_cidr_and_network_without_ignoring_targets(self):
        self.assertEqual(rule_rows({'rules':['IP-CIDR6,2001:db8::/32,DIRECT,no-resolve','NETWORK,UDP,MAIN']}),
                         [('ipcidr','2001:db8::/32','DIRECT'),('network','udp','MAIN')])
        controller=Controller();controller.doc['rules']=['MATCH,DIRECT'];written=[]
        with self.assertRaisesRegex(ManagementError,'STALE_POLICY_SNAPSHOT'):
            reload_verified(BASE,self.candidate(),controller,lambda doc:None,written.append)
        self.assertFalse(any(call[0]=='PUT' for call in controller.calls));self.assertEqual(written,[])
    def test_rule_comparison_normalizes_domain_and_cidr_without_rewriting_options(self):
        rules=['domain,EXAMPLE.test,DIRECT','DOMAIN-SUFFIX,NESTED.TEST,MAIN','DOMAIN-KEYWORD,BLooM,DIRECT',
               'IP-CIDR,192.0.2.127/24,DIRECT,NO-RESOLVE','IP-CIDR6,2001:DB8::9/32,DIRECT',
               'SRC-IP-CIDR,198.51.100.2/24,DIRECT','MATCH,MAIN']
        expected=[('domain','example.test','DIRECT'),('domainsuffix','nested.test','MAIN'),('domainkeyword','bloom','DIRECT'),
                  ('ipcidr','192.0.2.0/24','DIRECT'),('ipcidr','2001:db8::/32','DIRECT'),
                  ('srcipcidr','198.51.100.0/24','DIRECT'),('match','','MAIN')]
        controller_rows=[{'type':kind,'payload':payload,'proxy':proxy} for kind,payload,proxy in expected]
        controller_rows[3].update(type='IPCIDR',payload='192.0.2.200/24')
        self.assertEqual(observed_rules({'rules':controller_rows}),expected)
        after={**deepcopy(BASE),'rules':rules};written=[]
        self.assertEqual(rule_rows(after),expected)
        reload_verified(BASE,after,Controller(),lambda doc:self.assertEqual(doc['rules'],rules),written.append)
        self.assertEqual(written[0]['rules'],rules)
        self.assertFalse(plan(BASE,{**after,'rules':['IP-CIDR,192.0.2.8/24,DIRECT,src']})['eligible'])

    def test_explicit_renames_restore_selector_and_lock_targets_including_child_groups(self):
        before=deepcopy(BASE)
        before['proxy-groups']=[{'name':'MAIN','type':'select','proxies':['DIRECT','Child']},
            {'name':'Child','type':'select','proxies':['DIRECT','Fixture']},
            {'name':'Auto','type':'url-test','proxies':['DIRECT','Child']}]
        after=deepcopy(before);renames={'MAIN':'Main new','Child':'Child new','Auto':'Auto new'}
        for group in after['proxy-groups']:
            group['name']=renames[group['name']]
            group['proxies']=[renames.get(proxy,proxy) for proxy in group['proxies']]
        after['rules']=['MATCH,Main new']
        class GroupController(Controller):
            def __init__(self):
                super().__init__();self.doc=deepcopy(before)
                self.choices={'GLOBAL':'MAIN','MAIN':'Child','Child':'Fixture','Auto':'Child'}
            def request(self,method,path,body=None):
                if path=='/proxies':
                    current={group['name']:{'type':GROUP_TYPES[group['type']],'all':group['proxies'],
                        ('now' if group['type']=='select' else 'fixed'):self.choices.get(group['name'],'DIRECT')}
                        for group in self.doc['proxy-groups']}
                    current['GLOBAL']={'type':'Selector','all':['DIRECT',*current],'now':self.choices.get('GLOBAL','DIRECT')}
                    return {'proxies':current},self.peer
                if method=='PUT' and path.startswith('/proxies/'):
                    from urllib.parse import unquote
                    self.choices[unquote(path.split('/')[-1])]=body['name']
                    return None,self.peer
                value,peer=super().request(method,path,body)
                if path.startswith('/configs?'):self.choices={}
                return value,peer
        controller=GroupController();decision,update=policy_candidate(before,after,{}, {},renames=renames)
        self.assertTrue(decision['eligible']);self.assertEqual(update['renames'],renames)
        reload_verified(update['before'],update['after'],controller,lambda doc:None,lambda doc:None,renames=update['renames'])
        self.assertEqual(controller.choices,{'GLOBAL':'Main new','Main new':'Child new','Child new':'Fixture','Auto new':'Child new'})
    def test_automatic_group_manual_lock_is_restored_and_verified(self):
        class LockedController(Controller):
            def __init__(self):super().__init__();self.fixed='Fixture'
            def request(self,method,path,body=None):
                if path=='/proxies/Auto':
                    self.calls.append((method,path,body));self.fixed=body['name'];return None,self.peer
                value,peer=super().request(method,path,body)
                if path.startswith('/configs?'):self.fixed=''
                if path=='/proxies':
                    value['proxies']['Auto']={'type':'URLTest','all':['Fixture','DIRECT'],'fixed':self.fixed}
                return value,peer
        before=deepcopy(BASE);before['proxy-groups'].append({'name':'Auto','type':'url-test','proxies':['Fixture','DIRECT']})
        after=deepcopy(before);after['rules'].insert(0,'DOMAIN,blocked.example,REJECT')
        controller=LockedController();controller.doc=deepcopy(before)
        reload_verified(before,after,controller,lambda doc:None,lambda doc:None)
        self.assertEqual(controller.fixed,'Fixture')
        self.assertTrue(any(call[:2]==('PUT','/proxies/Auto') for call in controller.calls))
    def test_204_without_rules_loaded_and_process_replacement_never_persist_success(self):
        for kind in ['ignore','changed']:
            controller=Controller();setattr(controller,kind,True);written=[]
            with self.assertRaises(ManagementError):reload_verified(BASE,self.candidate(),controller,lambda doc:None,written.append)
            self.assertEqual(written,[])

    def test_candidate_payload_reaches_apply_policy_and_preview_has_no_effects(self):
        import tempfile
        from manage_common import Layout
        from manage_config import ConfigManager
        from manage_model import settings_revision
        from manage_runtime import System

        changed = self.candidate()
        renamed = deepcopy(BASE)
        renamed['proxy-groups'][0]['name'] = 'New main'
        renamed['rules'] = ['MATCH,New main']
        scenarios = ((changed, {}, True), (renamed, {'MAIN': 'New main'}, True), (changed, {}, False))
        for after, renames, include_map in scenarios:
            with self.subTest(renames=renames, include_map=include_map), tempfile.TemporaryDirectory() as directory:
                layout = Layout(directory)
                ini = layout.path('etc/paopaogw/files/ppgw.ini')
                ini.parent.mkdir(parents=True)
                ini.write_text('#paopao-gateway\nmode=yaml\nclash_web_password=long-fixture-password\n')
                policy = ini.parent/'clash-policy.json'
                system = System(layout)
                manager = ConfigManager(layout, system)
                result, update = policy_candidate(BASE, after, {}, {}, renames=renames)
                self.assertTrue(result['eligible'])
                if not include_map:
                    del update['renames']
                args = dict(policy_update=b'{"fixture":true}', mihomo_update=update)
                original = {'boot_id': 'fixture'}
                system._old_runtime = original
                with (patch.object(Layout, 'live', new_callable=PropertyMock, return_value=True),
                      patch.object(layout, 'require_root'),
                      patch.object(system, 'command', side_effect=AssertionError('unexpected system call')),
                      patch.object(system, 'preflight'), patch.object(system, 'prepare') as prepare,
                      patch.object(system, 'status', return_value={'paopaogw': {'active': True, 'enabled': False}}),
                      patch.object(system, 'wait', return_value={**original, 'status': 'running'}),
                      patch('mihomo_reload.apply_policy', return_value={'method': 'mihomo_reload'}) as apply):
                    preview = manager.apply({}, settings_revision(layout), dry_run=True, **args)
                    self.assertEqual(preview['action'], 'mihomo_reload')
                    self.assertFalse(hasattr(system, '_mihomo_update'))
                    self.assertFalse(policy.exists()); self.assertIsNone(manager.journal())
                    self.assertFalse(layout.path('var/lib/paopaogw/admin/management.lock').exists())
                    prepare.assert_not_called(); apply.assert_not_called()
                    for invalid in ({'renames': None}, {'renames': []}, {'renames': {False: 'New'}},
                                    {'renames': {'MAIN': ''}}, {'renames': {'MAIN': 1}},
                                    {'renames': {'': 'New'}}, {'other': 1}):
                        with self.assertRaisesRegex(ManagementError, 'MIHOMO_RELOAD_UNSUPPORTED'):
                            manager.apply({}, settings_revision(layout), dry_run=True,
                                          policy_update=args['policy_update'], mihomo_update={**update, **invalid})
                    result = manager.apply({}, settings_revision(layout), **args)
                    self.assertEqual(result['action'], 'mihomo_reload')
                    self.assertEqual(result['runtime']['application']['method'], 'mihomo_reload')
                    self.assertEqual(apply.call_args.args[1], update)
                    self.assertEqual(policy.read_bytes(), args['policy_update'])

    def test_config_transaction_reports_hot_action_and_rolls_back_persistent_policy_on_failure(self):
        import tempfile
        from manage_common import Layout
        from manage_model import settings_revision
        from manage_config import ConfigManager
        from test_manage_config import FakeSystem
        with tempfile.TemporaryDirectory() as directory:
            layout=Layout(directory);ini=layout.path('etc/paopaogw/files/ppgw.ini');ini.parent.mkdir(parents=True);ini.write_text('#paopao-gateway\nmode=yaml\nclash_web_password=long-fixture-password\n')
            policy=ini.parent/'clash-policy.json';policy.write_text('{"old":true}');original=policy.read_bytes();system=FakeSystem();manager=ConfigManager(layout,system);update={'before':deepcopy(BASE),'after':self.candidate()}
            preview=manager.apply({},settings_revision(layout),policy_update=b'{"new":true}',mihomo_update=update,dry_run=True)
            self.assertEqual(preview['action'],'mihomo_reload');self.assertEqual(policy.read_bytes(),original)
            system.fail=True
            with self.assertRaisesRegex(ManagementError,'APPLY_FAILED_ROLLED_BACK'):manager.apply({},settings_revision(layout),policy_update=b'{"new":true}',mihomo_update=update)
            self.assertEqual(system.calls,['mihomo_reload','restore']);self.assertEqual(policy.read_bytes(),original);self.assertEqual(manager.journal()['phase'],'rolled_back')
            preview=manager.apply({'ini':{'subtime':'6h'}},settings_revision(layout),policy_update=b'{"new":true}',mihomo_update=update,dry_run=True);self.assertEqual(preview['action'],'restart')

if __name__=='__main__':unittest.main()
