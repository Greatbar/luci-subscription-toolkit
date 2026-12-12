// SPDX-License-Identifier: GPL-2.0-only
// Appended to the real backend definitions by the unit runner (no network).
let passed=0;
function assert(ok,label) { if(!ok)die(label);passed++; }
function copy(value) {return json(sprintf('%J',value));}
function rejected(fn, label) {
    let error;
    try { fn(); } catch (e) { error = e.message; }
    assert(error == 'state_conflict', label);
}
let fixture_node={id:'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',name:'A',outbound:{type:'vless',server:'node.example',server_port:443,uuid:'00000000-0000-4000-8000-000000000001'}};
// The previous serializer emitted sni= for an empty field and sni=null for an
// absent field. Reconstruct its signed input independently of the current writer.
let original_hash = hash;
hash = text => text;
let saved_managed = managed_configuration, saved_api = api, saved_runtime = runtime;
let fixture_link, fixture_out;
managed_configuration = function(nodes, serialize, parse) {
    return { connection_type: 'proxy', proxy_config_type: 'selector',
        selector_proxy_links: map(nodes ? map(nodes, serialize ?? proxy_uri) : [fixture_link], parse ?? server_uri) };
};
api = () => ({ all: ['main-1-out'], now: 'main-1-out' });
runtime = () => ({ outbounds: [{ type: 'selector', tag: 'main-out', outbounds: ['main-1-out'] }, fixture_out] });
for (let missing in [false, true]) {
    let node = copy(fixture_node);
    node.outbound.tls = missing ? { enabled: true } : { enabled: true, server_name: '' };
    let old = { schema_version: 2, nodes: [node], selected_id: node.id };
    let managed = managed_configuration(old.nodes);
    managed.selector_proxy_links[0].query.sni = missing ? 'null' : '';
    old.managed_hash = hash(canonical(managed));
    old.state_hash = state_digest(old);
    let before = canonical(old);
    fixture_link = proxy_uri(node);
    fixture_out = { ...node.outbound, tls: { enabled: true }, tag: 'main-1-out' };
    assert(actual_selection(old) == node.id, 'accepted old signature with native omitted SNI');
    let interrupted = { before_managed: old.managed_hash, after_managed: 'different' };
    assert(transaction_owns_main(interrupted, old), 'interrupted 0.3.2 apply before write');
    fixture_link = replace(fixture_link, 'security=tls', 'security=tls&sni=');
    assert(actual_selection(old) == node.id, 'empty native SNI is equivalent');
    assert(canonical(old) == before, 'legacy SNI signature validated without resealing');
    fixture_link = replace(fixture_link, 'sni=', 'sni=null');
    rejected(() => actual_selection(old), 'literal null hostname is distinct');
    fixture_link = proxy_uri(node);
    fixture_out.tls.server_name = 'changed-sni';
    rejected(() => actual_selection(old), 'different runtime TLS hostname is distinct');
    fixture_link = replace(fixture_link, 'security=tls', 'security=tls&sni=changed-sni');
    assert(!transaction_owns_main(interrupted, old), 'foreign MAIN cannot satisfy old transaction');
    fixture_link = proxy_uri(node);
    assert(transaction_owns_main({ rollback_managed: hash(canonical(managed_configuration())) }, old),
        'normalized MAIN written during an interrupted rollback');
    old.nodes[0].outbound.server_port++;
    rejected(() => validate_state(old), 'changed old signed outbound');
    old.state_hash = state_digest(old);
    rejected(() => validate_state(old), 'legacy digest must match exact configuration');
}
managed_configuration = saved_managed; api = saved_api; runtime = saved_runtime;
hash = original_hash;
let skip_ru = { get: (config, section, key) => key == 'exclude_ru_automatic' ? '1' : null };
let alternate = { ...fixture_node, id: 'alternate', outbound: { ...fixture_node.outbound, server_port: 444 } };
let marked = { ...fixture_node, id: 'mirror', name: '[RU] Mirror' };
let exclusions = automatic_exclusions(skip_ru, [fixture_node, alternate], [marked]);
assert(!automatic_allowed(fixture_node, exclusions), 'fresh_RU_label_blocks_accepted_copy_of_same_profile');
assert(automatic_allowed(alternate, exclusions), 'fresh_RU_label_does_not_block_a_different_connection');
assert(automatic_allowed(fixture_node, automatic_exclusions({ get: () => null }, [fixture_node], [marked])),
    'pending_label_cannot_override_disabled_RU_filter');
let original_configuration = ctx, original_health = health;
ctx = skip_ru;
health = () => true;
exclusions = automatic_exclusions(ctx, [marked], [fixture_node, alternate]);
assert(healthy_fallback([fixture_node, alternate], null, exclusions) == alternate.id,
    'automatic_apply_skips_pending_copy_of_accepted_RU_profile');
ctx = original_configuration;
health = original_health;
// Exercise fetch -> read-only conflict preview without touching production files.
let duplicate_nodes = map(['a','b'], (label,i) => ({
    ...fixture_node, id:label, name:'Alpha', outbound:{...fixture_node.outbound,server:label+'.example'}
}));
let mem = {}, now = time();
save = function(path, value) { mem[path] = value; };
load = (path, fallback) => mem[path] ?? fallback;
require_operation = () => true;
state_seed = () => mem[BASE + '/state.json'];
actual_selection = () => 'a';
mem[BASE + '/state.json'] = { nodes:duplicate_nodes, selected_id:'a' };
download_subscription = () => ({
    nodes:map(duplicate_nodes, n => ({name:n.name, outbound:{...n.outbound,server:'new-'+n.outbound.server}})),
    verified_at:now, used:'direct', skipped:[], source_order:{}
});
fetch();
assert(mem[TMP + '/status.json'].fetch_stage_error == 'ambiguous_identity' && !mem[BASE+'/pending.json'],
    'ambiguous_fetch_never_stages');
let view = journal_report();
assert(!view.preview_version && !view.preview && length(view.conflict.added)==2 &&
    length(view.conflict.removed)==2 && !length(view.conflict.changed) &&
    index(canonical(view),'.example')<0, 'conflict_preview_lists_labels_only');
mem[TMP + '/status.json'].last_success = now-1;
assert(!journal_report().conflict,'unrelated_download_is_not_a_preview');
print(sprintf('%J\n',{passed}));
