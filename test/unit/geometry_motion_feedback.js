const test = require('tap').test;
const VM = require('../../src/virtual-machine');
const Sprite = require('../../src/sprites/sprite');
const Renderer = require('../fixtures/component-renderer');
const Containers = require('../../src/extensions/scratch3_containers');
const ContainerOption = require('../../src/util/container-option');

const setup = (nested = false) => {
    const vm = new VM();
    const renderer = new Renderer();
    renderer.setDrawableContainerPaths = () => {};
    renderer.setDrawableContainerOrder = () => {};
    renderer.getContainerGeometryFrame = () => ({x: 0, y: 0, width: 100, height: 60});
    vm.attachRenderer(renderer);
    const add = name => {
        const sprite = new Sprite(null, vm.runtime);
        sprite.name = name;
        sprite.costumes = [{name: 'costume', skinId: 0}];
        const target = sprite.createClone();
        vm.runtime.addTarget(target);
        return target;
    };
    add('Stage').isStage = true;
    const target = add(nested ? 'A//B//Sprite' : 'A//Sprite');
    const marker = add('Marker');
    marker.setXY(0, 150);
    vm.setSpriteFolderContainer('A', true);
    if (nested) {
        vm.setSpriteFolderContainer('A//B', true);
        vm.setSpriteContainerTransform('A', {direction: 45});
        vm.setSpriteContainerTransform('A//B', {direction: 60});
    } else {
        vm.setSpriteContainerGeometry('A', {frame: {x: 0, y: 0, width: 100, height: 60},
            perspective: [[20, 0], [-20, 0], [0, 0], [0, 0]]});
    }
    vm.extensionManager.loadExtensionIdSync('containers');
    return {vm, target};
};

for (const [enabled, nested] of [[false, false], [true, false], [false, true], [true, true]]) {
    test(`unprojectable motion warns and continues with compiler=${enabled}, nested=${nested}`, t => {
        const {vm, target} = setup(nested);
        const previousDocument = global.document;
        global.document = {hidden: true};
        t.teardown(() => {
            if (typeof previousDocument === 'undefined') delete global.document;
            else global.document = previousDocument;
            vm.quit();
        });
        vm.setCompilerOptions({enabled});
        for (const [opcode, args, fields = {}, collapsed = false] of [
            ['containers_goToWorldXY', nested ? {X: 30, Y: 40} : {X: 0, Y: 150}],
            ['containers_setWorldProperty', {VALUE: 150}, {PROPERTY: 'y'}],
            ['motion_goto', {TO: 'Marker'}],
            ['motion_glideto', {TO: 'Marker', SECS: 10}],
            ['motion_pointtowards', {TOWARDS: 'Marker'}],
            ['motion_ifonedgebounce', {}, {}, true],
            ['containers_setWorldProperty', {VALUE: 45}, {PROPERTY: 'direction'}, true]
        ]) {
            vm.runtime.logger.clear();
            vm.setSpriteContainerStretch('A', {x: nested || collapsed ? 0 : 100, y: 100});
            target.setXY(0, 0);
            target.setDirection(90);
            target.getBounds = () => ({left: -300, right: -200, bottom: -5, top: 5});
            target.blocks.deleteAllBlocks();
            const block = (id, op, parent, next, inputs = {}, values = {}) => target.blocks.createBlock({id,
                opcode: op,
                parent,
                next,
                inputs,
                fields: Object.fromEntries(Object.entries(values).map(([name, value]) => [name, {name, value}])),
                topLevel: !parent,
                shadow: op === 'text'});
            block('before', 'looks_hide', null, 'warning');
            block('warning', opcode, 'before', 'after',
                Object.fromEntries(Object.keys(args).map(name => [name, {name, block: name}])), fields);
            for (const [name, value] of Object.entries(args)) block(name, 'text', 'warning', null, {}, {TEXT: value});
            block('after', 'looks_show', 'warning', null);
            for (let repeat = 0; repeat < 3; repeat++) {
                const thread = vm.runtime._pushThread('before', target, {stackClick: true});
                for (let step = 0; step < 5; step++) vm.runtime._step();
                t.equal(Boolean(thread.isCompiled), enabled, opcode);
            }
            t.same([target.x, target.y, target.direction], [0, 0, 90], `${opcode} preserves state`);
            t.ok(target.visible, `${opcode} continues immediately`);
            const entries = vm.runtime.logger.getEntries();
            t.equal(entries.length, 1, opcode);
            t.match(entries[0], {code: 'COORDINATE_TRANSFORM_FAILED',
                source: 'motion',
                targetId: target.id,
                blockId: 'warning',
                subjectName: target.getName(),
                count: 3}, opcode);
        }
        t.end();
    });
}

test('coordinate queries and local recovery remain quiet; successful world movement still works', t => {
    const {vm, target} = setup();
    t.notOk(target.worldToLocal(0, 150).every(Number.isFinite));
    t.equal(target.setWorldPosition(0, 150), false, 'setter reports failure to its caller');
    target.setXY(0, -150);
    t.same([target.x, target.y], [0, -150], 'local movement can cross the horizon');
    target.setXY(0, 0);
    t.equal(target.setWorldPosition(0, 30), true);
    t.ok(Math.abs(target.getWorldPosition()[1] - 30) < 1e-6);
    t.same(vm.runtime.logger.getEntries(), [], 'low-level operations and queries do not log');
    vm.quit();
    t.end();
});

test('collapsed axes stay singular across nested rotations, including named and relative reporters', t => {
    const {vm, target} = setup(true);
    t.teardown(() => vm.quit());
    const extension = new Containers(vm.runtime);
    target.setXY(3, 4);
    target.setDirection(17);
    for (const stretch of [{x: 0, y: 100}, {x: 100, y: 0}]) {
        vm.setSpriteContainerStretch('A', stretch);
        t.equal(target.setWorldPosition(30, 40), false);
        t.equal(target.setWorldDirection(45), false);
        t.same([target.x, target.y, target.direction], [3, 4, 17]);
        for (const space of ['A//B', ContainerOption.SELF]) {
            for (const property of ['x', 'y', 'direction']) {
                t.equal(extension.targetProperty({SPACE: space, PROPERTY: property, TARGET: 'Marker'}, {target}), 0);
            }
            const point = {FROM: ContainerOption.STAGE, TO: space, X: 30, Y: 40, COORDINATE: 'x'};
            t.equal(extension.convertPoint(point, {target}), 0);
        }
    }
    t.same(vm.runtime.logger.getEntries(), [], 'queries and low-level setters remain quiet');
    vm.setSpriteContainerStretch('A', {x: -100, y: 100});
    for (const path of ['A', 'A//B']) vm.setSpriteContainerTransform(path, {size: 0.01});
    const world = target.getWorldPosition();
    target.setXY(0, 0);
    t.ok(target.setWorldPosition(...world), 'tiny but invertible mirrored transforms still work');
    t.ok(Math.abs(target.x - 3) < 1e-8 && Math.abs(target.y - 4) < 1e-8);
    t.ok(target.setWorldDirection(45));
    t.ok(Math.abs(target.getWorldDirection() - 45) < 1e-8);
    t.end();
});
