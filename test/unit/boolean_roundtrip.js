const fs = require('fs');
const path = require('path');
const test = require('tap').test;
const Storage = require('scratch-storage');
const VM = require('../../src/virtual-machine');
const adapter = require('../../src/engine/adapter');
const {serializeBlocks} = require('../../src/serialization/sb3');
const Renderer = require('../fixtures/component-renderer');

// Blockly uses the string "false" for the parameter default. Comparing the
// supplied value with 0 distinguishes the boolean false from that string.
const xml = [
    '<block type="procedures_definition" x="20" y="20"><statement name="custom_block">',
    '<shadow type="procedures_prototype"><mutation proccode="test %b" argumentids="[&quot;b&quot;]" ',
    'argumentnames="[&quot;flag&quot;]" argumentdefaults="[&quot;false&quot;]" warp="false"></mutation>',
    '<value name="b"><shadow type="argument_reporter_boolean"><field name="VALUE">flag</field></shadow></value>',
    '</shadow></statement><next><block type="data_setvariableto"><field name="VARIABLE" id="v">out</field>',
    '<value name="VALUE"><block type="operator_equals"><value name="OPERAND1">',
    '<block type="argument_reporter_boolean"><field name="VALUE">flag</field></block></value>',
    '<value name="OPERAND2"><shadow type="text"><field name="TEXT">0</field></shadow></value>',
    '</block></value></block></next></block>',
    '<block type="event_whenflagclicked" x="20" y="150"><next><block type="procedures_call">',
    '<mutation proccode="test %b" argumentids="[&quot;b&quot;]" warp="false"></mutation>',
    '<value name="b"><shadow type="operator_boolean"><field name="VALUE">FALSE</field></shadow></value>',
    '</block></next></block>'
].join('');

for (const enabled of [false, true]) {
    test(`false procedure input survives an SB3 round trip with compiler=${enabled}`, async t => {
        const vm = new VM();
        const previousDocument = global.document;
        global.document = {hidden: true};
        t.teardown(() => {
            if (typeof previousDocument === 'undefined') delete global.document;
            else global.document = previousDocument;
            vm.quit();
        });
        vm.setCompilerOptions({enabled});
        vm.attachStorage(new Storage());
        vm.attachRenderer(new Renderer());
        await vm.loadProject(fs.readFileSync(path.join(__dirname, '../fixtures/default.sb3')));
        const stage = vm.runtime.getTargetForStage();
        stage.createVariable('v', 'out', '', false);
        for (const block of adapter({xml: {outerHTML: xml}})) stage.blocks.createBlock(block);

        const run = () => {
            const target = vm.runtime.getTargetForStage();
            t.not(vm.editingTarget, target, 'no workspace hydration on the target being tested');
            target.variables.v.value = 'not run';
            vm.greenFlag();
            const thread = vm.runtime.threads.find(item => item.target === target);
            for (let i = 0; i < 5; i++) vm.runtime._step();
            t.equal(Boolean(thread.isCompiled), enabled);
            return target.variables.v.value;
        };
        t.equal(run(), true, 'before save');
        await vm.loadProject(await vm.saveProjectSb3('nodebuffer'));
        t.equal(run(), true, 'immediately after load');
    });
}

test('extension inputs keep both visible and covered false shadows', t => {
    const blocks = adapter({xml: {outerHTML: [
        '<block type="example_set" id="parent" x="0" y="0">',
        '<value name="A"><shadow type="operator_boolean" id="a"><field name="VALUE">FALSE</field></shadow></value>',
        '<value name="B"><shadow type="operator_boolean" id="b"><field name="VALUE">FALSE</field></shadow>',
        '<block type="operator_not" id="actual"></block></value></block>'
    ].join('')}});
    const [serialized] = serializeBlocks(Object.fromEntries(blocks.map(block => [block.id, block])));
    t.same(serialized.parent.inputs.A, [1, 'a']);
    t.same(serialized.parent.inputs.B, [3, 'actual', 'b']);
    t.ok(serialized.a && serialized.b);
    t.end();
});
