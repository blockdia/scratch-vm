const test = require('tap').test;
const VM = require('../../src/virtual-machine');
const Sprite = require('../../src/sprites/sprite');
const Renderer = require('../fixtures/component-renderer');

const setup = t => {
    const vm = new VM();
    t.teardown(() => vm.quit());
    const renderer = new Renderer();
    renderer.setDrawableContainerPaths = (layer, memberships) => {
        renderer.memberships = memberships;
    };
    renderer.setDrawableContainerOrder = () => {};
    vm.attachRenderer(renderer);
    const add = name => {
        const sprite = new Sprite(null, vm.runtime);
        sprite.name = name;
        sprite.costumes = [{name: 'costume', skinId: 0}];
        const target = sprite.createClone();
        vm.runtime.addTarget(target);
        return target;
    };
    return {vm, renderer, containers: vm.runtime.spriteContainers, add};
};

test('converting an outer folder updates existing clones without changing instance identity', t => {
    const {vm, renderer, containers, add} = setup(t);
    const original = add('A//N//actor');
    containers.set('A//N', true);
    const [clone] = containers.createClone('A//N');
    const instance = containers.getContainingContainer(clone).id;
    containers.setTransform(instance, {x: 5});
    const child = clone.makeClone();
    vm.runtime.addTarget(child);
    containers.set('A', true);
    containers.setTransform('A', {x: 100});
    containers.setVisible('A', false);
    t.equal(containers.getParentId(instance), '@container:A');
    t.same(original.getWorldPosition(), [100, 0]);
    for (const target of [clone, child]) {
        t.same(target.getWorldPosition(), [105, 0]);
        t.notOk(target.isEffectivelyVisible());
        t.same(renderer.memberships.find(m => m.drawables.includes(target.drawableID)).containers,
            ['A', instance]);
    }
    const copies = containers.createClone('A');
    t.equal(copies.length, 3, 'the new parent includes every live member');
    const subtree = copies.map(target => target._containerClonePaths.slice());
    containers.set('A', false);
    t.equal(containers.getParentId(instance), '');
    t.same(clone.getWorldPosition(), [5, 0], 'outer transform removed');
    t.ok(child.isEffectivelyVisible(), 'outer hide removed');
    t.same(copies.map(target => target._containerClonePaths), subtree, 'cloned subtrees retain their identity');
    t.end();
});

test('container edits sync affected members and nested appearances without rebuilding layers', t => {
    const {vm, renderer, containers, add} = setup(t);
    const first = add('A//B//first');
    const second = add('A//B//second');
    const outside = add('C//outside');
    containers.set('A', true);
    containers.set('A//B', true);
    containers.set('C', true);
    const clones = containers.createClone('A//B');
    const instance = containers.getContainingContainer(clones[0]).id;
    const bubble = renderer.createDrawable();
    first.setCustomState('Scratch.looks', {drawableId: bubble});
    containers.sync();
    const memberships = renderer.memberships;
    const batches = [];
    renderer.updateDrawableContainerAppearances = states => {
        batches.push(states.map(s => s.id));
        states.forEach(state => renderer.containerAppearances.set(state.id, state));
    };
    const moved = [];
    const update = renderer.updateDrawableParentTransform.bind(renderer);
    renderer.updateDrawableParentTransform = (id, matrix) => {
        moved.push(id);
        update(id, matrix);
    };
    let orderReads = 0;
    renderer.getDrawableOrder = () => ++orderReads;
    let outsideReads = 0;
    outside.getName = () => {
        outsideReads++;
        return outside.sprite.name;
    };
    let visualX;
    first.onTargetVisualChange = () => {
        visualX = renderer.containerAppearances.get('A//B').matrix[4];
    };
    vm.setSpriteContainerTransform('A//B', {x: 10});
    t.same(moved.splice(0), [first.drawableID, second.drawableID], 'source edit leaves its instances alone');
    t.same(batches.pop(), ['A//B'], 'one appearance per container, even with multiple members');
    t.equal(visualX, 10, 'visual callbacks see the updated nested appearance');
    vm.setSpriteContainerTransform('A', {x: 25});
    t.same(moved.splice(0), [first, second, ...clones].map(target => target.drawableID));
    t.same(batches.pop(), ['A', 'A//B', instance]);
    t.equal(visualX, 35);
    t.same(clones[0].getWorldPosition(), [25, 0]);
    vm.setSpriteContainerStretch('A', {x: 200, y: 100});
    t.equal(visualX, 45, 'stretch updates the world position of a nested appearance');
    t.same(batches.pop(), ['A', 'A//B', instance]);
    renderer.getContainerGeometryFrame = () => ({x: 0, y: 0, width: 100, height: 60});
    const perspective = [[5, 0], [-5, 0], [0, 0], [0, 0]];
    vm.setSpriteContainerGeometry(instance, {perspective});
    t.same(batches.pop(), [instance], 'instance geometry avoids unrelated appearances');
    t.same(renderer.containerAppearances.get(instance).geometry.perspective, perspective);
    const moveCount = moved.length;
    vm.setSpriteContainerVisible('A', false);
    t.notOk(renderer._allDrawables[bubble]._visible, 'bubble follows parent visibility');
    t.notOk(clones[1].isEffectivelyVisible());
    t.equal(moved.length, moveCount, 'visibility does not resend parent transforms');
    t.equal(batches.length, 0, 'visibility does not resend appearances');
    t.equal(renderer.memberships, memberships, 'layer membership was not rebuilt');
    t.equal(orderReads, 0, 'execution order was not recomputed');
    t.equal(outsideReads, 0, 'sync and editor metadata skip unrelated sprites');
    t.end();
});

test('structural changes and interrupted incremental updates invalidate container membership', t => {
    const {vm, renderer, containers, add} = setup(t);
    const first = add('A//first');
    const second = add('B//second');
    containers.set('A', true);
    containers.set('B', true);
    containers.setEffects('B', {ghost: 20});
    containers.setTransform('A', {x: 10});
    t.equal(renderer.containerAppearances.get('B').effects.ghost, 20, 'older renderers retain sibling effects');
    vm.renameSprite(first.id, 'B//first');
    t.same(containers.serialize().map(c => c.path), ['B']);
    t.equal(containers.resolveReference('A'), null);
    containers.setTransform('B', {x: 20});
    t.same(first.getWorldPosition(), [20, 0], 'new parent moves a renamed member');
    vm.runtime.disposeTarget(second);
    renderer.updateDrawableContainerAppearances = () => {
        throw new Error('interrupted');
    };
    t.throws(() => containers.setTransform('B', {x: 30}), /interrupted/);
    const before = renderer.memberships;
    containers.setVisible('B', false);
    t.not(renderer.memberships, before, 'a failed update forces a full synchronization on retry');
    t.equal(renderer.containerAppearances.get('B').matrix[4], 30, 'retry publishes the pending transform');
    t.same(renderer.memberships, [{containers: ['B'], drawables: [first.drawableID]}]);
    t.end();
});

test('container pen callbacks follow a reordered target list', t => {
    const {vm, containers, add} = setup(t);
    const first = add('A//first');
    const second = add('A//second');
    containers.set('A', true);
    const strokes = [];
    for (const sprite of [first, second]) {
        sprite.onTargetMoved = (target, x, y, force, previous) => strokes.push([target.getName(), previous[0]]);
    }
    vm.reorderTarget(0, 1);
    containers.setTransform('A', {x: 10});
    containers.setTransform('A', {x: 20});
    t.same(strokes, [['A//second', 0], ['A//first', 0], ['A//second', 10], ['A//first', 10]]);
    t.end();
});
