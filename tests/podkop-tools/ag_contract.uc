// SPDX-License-Identifier: GPL-2.0-only
// Appended to the real backend definitions by the unit runner (no network).
let ag_passed=0;
function ag_assert(ok,label) { if(!ok)die(label);ag_passed++; }
function ag_copy(value) {return json(sprintf('%J',value));}
function ag_rejected(fn,label) {
    let error;try{fn();}catch(e){error=e.message;}
    ag_assert(index(['state_conflict','antigravity_node_missing','routing_changed'],error)>=0,label);
}
let ag_node={id:'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',name:'A',outbound:{type:'vless',server:'node.example',server_port:443,uuid:'00000000-0000-4000-8000-000000000001'}};
let ag_fields={subscription_node_id:ag_node.id,proxy_config_type:'selector',selector_proxy_links:[proxy_uri(ag_node)]};
let ag_config={get:function(package,section,key){return key ? ag_fields[key] : 'section';}};
let ag_generated={outbounds:[{...ag_node.outbound,tag:'antigravity-1-out'},{type:'selector',tag:'antigravity-out',outbounds:['antigravity-1-out']}]};
for(let tag in ['antigravity-99-out','antigravity-000-out','custom-out']) {
    let value=ag_copy(ag_generated);push(value.outbounds,{type:'direct',tag});
    verify_antigravity(ag_config,[ag_node],value,'state_conflict');ag_passed++;
}
let ag_bad=ag_copy(ag_generated);ag_bad.outbounds[0].server_port=444;
ag_rejected(()=>verify_antigravity(ag_config,[ag_node],ag_bad,'state_conflict'),'changed owned profile');
ag_bad=ag_copy(ag_generated);ag_bad.outbounds[1].outbounds=['custom-out'];
ag_rejected(()=>verify_antigravity(ag_config,[ag_node],ag_bad,'state_conflict'),'changed owned membership');
ag_bad=ag_copy(ag_generated);push(ag_bad.outbounds,ag_copy(ag_bad.outbounds[0]));
ag_rejected(()=>verify_antigravity(ag_config,[ag_node],ag_bad,'state_conflict'),'duplicate owned tag');
ag_fields.subscription_node_id=null;
verify_antigravity(ag_config,[ag_node],{outbounds:[{type:'direct',tag:'antigravity-out'}]},'state_conflict');ag_passed++;
ag_fields.subscription_node_id=ag_node.id;ag_fields.proxy_config_type='outbound';ag_fields.outbound_json=sprintf('%J',ag_node.outbound);
verify_antigravity(ag_config,[ag_node],{outbounds:[{...ag_node.outbound,tag:'antigravity-out'},{type:'direct',tag:'antigravity-99-out'}]},'state_conflict');ag_passed++;
ag_fields.subscription_node_id='bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
ag_rejected(()=>verify_antigravity(ag_config,[ag_node],{outbounds:[{...ag_node.outbound,tag:'antigravity-out'}]},'state_conflict'),'invalid explicit binding');
// The previous serializer emitted sni= for an empty field and sni=null for an
// absent field. Reconstruct its signed input independently of the current writer.
let original_hash = hash;
hash = text => text;
let saved_managed = managed_configuration, saved_api = api, saved_runtime = runtime, saved_ag = verify_antigravity;
let fixture_link, fixture_out;
managed_configuration = function(nodes, serialize, parse) {
    return { connection_type: 'proxy', proxy_config_type: 'selector',
        selector_proxy_links: map(nodes ? map(nodes, serialize ?? proxy_uri) : [fixture_link], parse ?? server_uri) };
};
api = () => ({ all: ['main-1-out'], now: 'main-1-out' });
runtime = () => ({ outbounds: [{ type: 'selector', tag: 'main-out', outbounds: ['main-1-out'] }, fixture_out] });
verify_antigravity = () => {};
for (let missing in [false, true]) {
    let node = ag_copy(ag_node);
    node.outbound.tls = missing ? { enabled: true } : { enabled: true, server_name: '' };
    let old = { schema_version: 2, nodes: [node], selected_id: node.id };
    let managed = managed_configuration(old.nodes);
    managed.selector_proxy_links[0].query.sni = missing ? 'null' : '';
    old.managed_hash = hash(canonical(managed));
    old.state_hash = state_digest(old);
    let before = canonical(old);
    fixture_link = proxy_uri(node);
    fixture_out = { ...node.outbound, tls: { enabled: true }, tag: 'main-1-out' };
    ag_assert(actual_selection(old) == node.id, 'accepted old signature with native omitted SNI');
    let interrupted = { before_managed: old.managed_hash, after_managed: 'different' };
    ag_assert(transaction_owns_main(interrupted, old), 'interrupted 0.3.2 apply before write');
    fixture_link = replace(fixture_link, 'security=tls', 'security=tls&sni=');
    ag_assert(actual_selection(old) == node.id, 'empty native SNI is equivalent');
    ag_assert(canonical(old) == before, 'legacy SNI signature validated without resealing');
    fixture_link = replace(fixture_link, 'sni=', 'sni=null');
    ag_rejected(() => actual_selection(old), 'literal null hostname is distinct');
    fixture_link = proxy_uri(node);
    fixture_out.tls.server_name = 'changed-sni';
    ag_rejected(() => actual_selection(old), 'different runtime TLS hostname is distinct');
    fixture_link = replace(fixture_link, 'security=tls', 'security=tls&sni=changed-sni');
    ag_assert(!transaction_owns_main(interrupted, old), 'foreign MAIN cannot satisfy old transaction');
    fixture_link = proxy_uri(node);
    ag_assert(transaction_owns_main({ rollback_managed: hash(canonical(managed_configuration())) }, old),
        'normalized MAIN written during an interrupted rollback');
    old.nodes[0].outbound.server_port++;
    ag_rejected(() => validate_state(old), 'changed old signed outbound');
    old.state_hash = state_digest(old);
    ag_rejected(() => validate_state(old), 'legacy digest must match exact configuration');
}
managed_configuration = saved_managed; api = saved_api; runtime = saved_runtime; verify_antigravity = saved_ag;
hash = original_hash;
print(sprintf('%J\n',{ag_passed}));
