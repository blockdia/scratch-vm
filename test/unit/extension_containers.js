const test = require('tap').test;
const VM = require('../../src/virtual-machine');
const Sprite = require('../../src/sprites/sprite');
const Containers = require('../../src/extensions/scratch3_containers');
const Pen = require('../../src/extensions/scratch3_pen');
const Renderer = require('../fixtures/component-renderer');
const ContainerOption = require('../../src/util/container-option');
const formatMessage = require('format-message');

const setup = () => {
    const vm = new VM();
    const renderer = new Renderer();
    renderer.setDrawableContainerPaths = () => {};
    renderer.setDrawableContainerOrder = (...args) => {
        renderer.containerOrder = args;
    };
    vm.attachRenderer(renderer);
    const add = name => {
        const sprite = new Sprite(null, vm.runtime);
        sprite.name = name;
        sprite.costumes = [{name: 'costume', skinId: 0}];
        const target = sprite.createClone();
        vm.runtime.addTarget(target);
        return target;
    };
    return {vm, renderer, add, extension: new Containers(vm.runtime), containers: vm.runtime.spriteContainers};
};

test('effect blocks address source and runtime containers without changing member effects', t => {
    const {vm, add, extension, containers} = setup();
    const target = add('A//one');
    vm.setSpriteFolderContainer('A', true);
    const util = {target};
    const args = {CONTAINER: ContainerOption.SELF, EFFECT: 'ghost', VALUE: 40};
    extension.setEffect(args, util);
    extension.changeEffect({...args, VALUE: 15}, util);
    t.equal(extension.effect(args, util), 55);
    t.equal(target.effects.ghost, 0);
    const clone = containers.createClone('A')[0];
    extension.clearEffects(args, {target: clone});
    t.equal(extension.effect(args, {target: clone}), 0);
    t.equal(extension.effect(args, util), 55);
    extension.clearEffects(args, util);
    t.notOk(containers.get('A').effects);
    vm.quit();
    t.end();
});

test('bounded container effects match sprite blocks for infinite and invalid numeric inputs', t => {
    const {vm, add, extension, renderer} = setup();
    const target = add('A//one');
    vm.setSpriteFolderContainer('A', true);
    const util = {target};
    const sprite = {
        effects: {},
        setEffect (name, value) {
            this.effects[name] = value;
        }
    };
    const values = [Infinity, -Infinity, 'Infinity', '-Infinity', NaN, 'not a number', 150, -150, 0];
    for (const EFFECT of ['ghost', 'brightness']) {
        for (const method of ['setEffect', 'changeEffect']) {
            for (const VALUE of values) {
                const args = {CONTAINER: ContainerOption.SELF, EFFECT, VALUE, CHANGE: VALUE};
                extension.setEffect({...args, VALUE: 40}, util);
                sprite.effects[EFFECT] = 40;
                vm.runtime.ext_scratch3_looks[method](args, {target: sprite});
                extension[method](args, util);
                const expected = sprite.effects[EFFECT];
                t.equal(extension.effect(args, util), expected, `${method} ${EFFECT} ${VALUE}`);
                const appearance = renderer.containerAppearances.get('A');
                t.equal((appearance.effects || {})[EFFECT] || 0, expected, 'renderer receives the clamped value');
                t.equal(target.effects[EFFECT], 0, 'member effect is unchanged');
            }
        }
    }
    for (const EFFECT of ['color', 'fisheye', 'whirl', 'pixelate', 'mosaic']) {
        const args = {CONTAINER: 'A', EFFECT, VALUE: 40};
        extension.setEffect(args, util);
        for (const VALUE of [Infinity, -Infinity]) {
            extension.setEffect({...args, VALUE}, util);
            extension.changeEffect({...args, VALUE}, util);
            t.equal(extension.effect(args, util), 40, 'unbounded non-finite effects preserve the old value');
        }
    }
    vm.quit();
    t.end();
});

test('localized container menus preserve the GUI message dictionary', async t => {
    const {vm, add, extension} = setup();
    const previousLocale = formatMessage.setup();
    const messages = {'containers.containingContainer': '所在容器', 'containers.innermostContainer': '最内层'};
    try {
        const target = add('A//one');
        vm.setSpriteFolderContainer('A', true);
        vm.runtime.setEditingTarget(target);
        await vm.setLocale('zh-cn', messages);
        t.equal(extension.getContainers()[0].text, '所在容器');
        t.equal(extension.getAncestorContainers()[0].text, '最内层');
        t.same(messages, {'containers.containingContainer': '所在容器', 'containers.innermostContainer': '最内层'},
            'format-message must not replace shared strings with its cached message objects');
    } finally {
        formatMessage.setup(previousLocale);
        vm.quit();
    }
});

test('a replacement message table for the current locale is applied', async t => {
    const {vm, extension} = setup();
    const previousLocale = formatMessage.setup();
    try {
        await vm.setLocale('zh-cn', {'containers.color': '颜色'});
        const effects = () => extension.getInfo().menus.effects.items;
        t.equal(effects()[0].text, '颜色');
        await vm.setLocale('zh-cn', {'containers.color': '色彩'});
        t.equal(effects()[0].text, '色彩');
        await vm.setLocale('zh-cn');
        t.equal(effects()[0].text, '色彩', 'omitting messages keeps the current table');
    } finally {
        formatMessage.setup(previousLocale);
        vm.quit();
    }
});

test('menus replace the current name with a relative choice and rename only named references', t => {
    const {vm, add, extension, containers} = setup();
    t.same(extension.getContainers().map(item => item.value), ['']);
    const target = add('A//N//one');
    const outside = add('outside');
    vm.setSpriteFolderContainer('A', true);
    vm.setSpriteFolderContainer('A//N', true);
    vm.runtime.setEditingTarget(target);
    t.same(extension.getContainers().map(item => item.value),
        [ContainerOption.SELF, 'A']);
    const clone = containers.createClone('A//N')[0];
    vm.runtime.setEditingTarget(clone);
    t.same(extension.getContainers().map(item => item.value), [ContainerOption.SELF, 'A'],
        'cloned members use the same relative menu semantics');
    vm.runtime.setEditingTarget(outside);
    t.same(extension.getContainers().map(item => item.value),
        ['A', 'A//N']);
    for (const [id, opcode, field, value] of [
        ['named', 'containers_menu_containers', 'containers', 'A//N'],
        ['self', 'containers_menu_containers', 'containers', ContainerOption.SELF],
        ['delete', 'containers_menu_ancestorContainers', 'ancestorContainers', 'A'],
        ['frame', 'containers_menu_coordinateSpaces', 'coordinateSpaces', 'A//N'],
        ['relative-frame', 'containers_menu_coordinateSpaces', 'coordinateSpaces', ContainerOption.SELF],
        ['clip-container', 'clipping_menu_objects', 'objects', '@container:A//N'],
        ['stretch-container', 'blockdiastretch_menu_objects', 'objects', '@container:A//N'],
        ['stretch-frame', 'blockdiastretch_menu_containers', 'containers', '@container:A//N'],
        ['clip-self', 'clipping_menu_objects', 'objects', '_myself_'],
        ['clip-current', 'clipping_menu_objects', 'objects', ContainerOption.SELF],
        ['literal', 'text', 'TEXT', 'A//N']
    ]) {
        target.blocks.createBlock({id,
            opcode,
            fields: {[field]: {name: field, value}},
            inputs: {},
            topLevel: true,
            shadow: true,
            parent: null,
            next: null});
    }
    containers.beginUpdate();
    containers.move('A', 'B');
    vm.renameSprite(target.id, 'B//N//one');
    containers.endUpdate();
    t.equal(target.blocks.getBlock('named').fields.containers.value, 'B//N');
    t.equal(target.blocks.getBlock('delete').fields.ancestorContainers.value, 'B');
    t.equal(target.blocks.getBlock('frame').fields.coordinateSpaces.value, 'B//N');
    t.equal(target.blocks.getBlock('relative-frame').fields.coordinateSpaces.value, ContainerOption.SELF);
    t.equal(target.blocks.getBlock('self').fields.containers.value, ContainerOption.SELF);
    t.equal(target.blocks.getBlock('clip-container').fields.objects.value, '@container:B//N');
    t.equal(target.blocks.getBlock('stretch-container').fields.objects.value, '@container:B//N');
    t.equal(target.blocks.getBlock('stretch-frame').fields.containers.value, '@container:B//N');
    t.equal(target.blocks.getBlock('clip-self').fields.objects.value, '_myself_');
    t.equal(target.blocks.getBlock('clip-current').fields.objects.value, ContainerOption.SELF);
    t.equal(target.blocks.getBlock('literal').fields.TEXT.value, 'A//N');
    vm.quit();
    t.end();
});

test('a named _mycontainer_ remains distinct from relative selections through renames', t => {
    const {vm, add, extension, containers} = setup();
    t.teardown(() => vm.quit());
    const root = add('A//one');
    const nested = add('A//N//two');
    vm.setSpriteFolderContainer('A', true);
    vm.setSpriteFolderContainer('A//N', true);
    vm.runtime.setEditingTarget(nested);
    const relative = ContainerOption.SELF;
    const named = '@container:_mycontainer_';
    const choices = ['containers', 'coordinateSpaces', 'ancestorContainers'];
    const inputs = nested.blocks;
    for (const field of choices) {
        for (const value of ['A', relative]) {
            inputs.createBlock({id: field + value,
                opcode: `containers_menu_${field}`,
                fields: {[field]: {name: field, value}},
                inputs: {},
                next: null,
                parent: null});
        }
    }
    const rename = (from, to, selection) => {
        containers.beginUpdate();
        containers.move(from, to);
        vm.renameSprite(root.id, `${to}//one`);
        vm.renameSprite(nested.id, `${to}//N//two`);
        containers.endUpdate();
        for (const field of choices) {
            t.equal(inputs.getBlock(`${field}A`).fields[field].value, selection, `${field} follows rename`);
            t.equal(inputs.getBlock(field + relative).fields[field].value, relative, `${field} preserves self`);
        }
        t.same(extension.getContainers().map(item => item.value), [relative, selection]);
        t.same(extension.getCoordinateSpaces().map(item => item.value), [ContainerOption.STAGE, relative, selection]);
        t.same(extension.getAncestorContainers().map(item => item.value), [relative, selection]);
    };
    rename('A', relative, named);
    t.equal(extension.getContainers()[1].text, relative, 'the label still displays the original name');
    extension.hide({CONTAINER: named}, {target: nested});
    t.notOk(containers.get(relative).visible);
    t.ok(containers.get(`${relative}//N`).visible, 'the relative selection targets another container');
    containers.setTransform(relative, {x: 20});
    containers.setTransform(`${relative}//N`, {x: 50});
    const point = FROM => extension.convertPoint({FROM, TO: ContainerOption.STAGE, X: 1, Y: 0, COORDINATE: 'x'},
        {target: nested});
    t.equal(point(named), 21);
    t.equal(point(relative), 71);
    const [outer, inner] = containers.createClone(relative);
    extension.deleteClone({CONTAINER: named}, {target: inner});
    t.notOk(vm.runtime.targets.includes(outer), 'the named ancestor is deleted together with the inner clone');
    t.notOk(vm.runtime.targets.includes(inner));
    t.ok(vm.runtime.targets.includes(root) && vm.runtime.targets.includes(nested), 'originals survive');
    rename(relative, 'B', 'B');
    t.end();
});

test('delete menus replace the innermost name and only list outer ancestors', t => {
    const {vm, add, extension, containers} = setup();
    const target = add('A//N//Folder//one');
    const outside = add('outside');
    const stage = add('Stage');
    stage.isStage = true;
    add('B//two');
    const root = add('A//root');
    for (const path of ['A', 'A//N', 'B']) vm.setSpriteFolderContainer(path, true);
    vm.runtime.setEditingTarget(root);
    t.same(extension.getAncestorContainers().map(item => item.value), [ContainerOption.SELF],
        'a single containing container is not duplicated by name');
    vm.runtime.setEditingTarget(target);
    t.same(extension.getAncestorContainers().map(item => item.value), [ContainerOption.SELF, 'A']);
    t.same(extension.getContainers().map(item => item.value), [ContainerOption.SELF, 'A', 'B'],
        'ordinary operations still address unrelated containers');
    const clone = containers.createClone('A')[0];
    vm.runtime.setEditingTarget(clone);
    t.same(extension.getAncestorContainers().map(item => item.value), [ContainerOption.SELF, 'A']);
    for (const editing of [outside, stage, null]) {
        vm.runtime.setEditingTarget(editing);
        t.same(extension.getAncestorContainers().map(item => item.value), [ContainerOption.SELF],
            'unrelated containers never become deletion choices');
    }
    t.equal(extension.getInfo().blocks.find(block => block.opcode === 'deleteClone')
        .arguments.CONTAINER.menu, 'ancestorContainers');
    vm.quit();
    t.end();
});

test('named inputs are literal paths without prefix decoding', t => {
    const {vm, add, extension, containers} = setup();
    const target = add('A//one');
    const other = add('_container_:A//two');
    vm.setSpriteFolderContainer('A', true);
    vm.setSpriteFolderContainer('_container_:A', true);
    extension.setProperty({CONTAINER: '_container_:A', PROPERTY: 'x', VALUE: 20}, {target});
    t.equal(containers.get('_container_:A').transform.x, 20, 'prefix-like text is an ordinary path');
    t.notOk(containers.get('A').transform, 'the prefix is never stripped to select another container');
    vm.runtime.setEditingTarget(other);
    t.same(extension.getContainers().map(item => item.value), [ContainerOption.SELF, 'A']);
    vm.setSpriteFolderContainer('_container_:A', false);
    extension.setProperty({CONTAINER: '_container_:A', PROPERTY: 'x', VALUE: 40}, {target});
    t.notOk(containers.get('A').transform, 'missing prefixed names do not fall back to a legacy selection');
    vm.quit();
    t.end();
});

test('transforms compose, validate numeric input, and update the editor without changing local sprite state', t => {
    const {vm, add, extension, containers} = setup();
    const target = add('A//N//one');
    vm.setSpriteFolderContainer('A', true);
    vm.setSpriteFolderContainer('A//N', true);
    target.setXY(10, 5);
    const util = {target};
    const args = {CONTAINER: ContainerOption.SELF, PROPERTY: 'x', VALUE: '20'};
    vm.runtime._refreshTargets = false;
    extension.setProperty(args, util);
    extension.changeProperty({...args, VALUE: '5'}, util);
    t.equal(extension.property(args, util), 25);
    t.ok(vm.runtime._refreshContainers, 'runtime changes refresh container controls at the next frame');
    t.notOk(vm.runtime._refreshTargets, 'container changes do not masquerade as a target update');
    extension.setProperty({CONTAINER: 'A', PROPERTY: 'size', VALUE: 200}, util);
    t.same(target.getWorldPosition(), [70, 10], 'nested transforms use local coordinates');
    t.same([target.x, target.y], [10, 5], 'member local properties are preserved');
    extension.goToXY({CONTAINER: ContainerOption.SELF, X: -10, Y: 20}, util);
    t.same(target.getWorldPosition(), [0, 50]);
    extension.setProperty({...args, PROPERTY: 'direction', VALUE: 450}, util);
    t.equal(extension.property({...args, PROPERTY: 'direction'}, util), 90);
    extension.setRotationStyle({CONTAINER: ContainerOption.SELF, STYLE: 'left-right'}, util);
    t.equal(containers.get('A//N').transform.rotationStyle, 'left-right');
    const saved = containers.serialize();
    for (const [PROPERTY, VALUE] of [['size', Infinity], ['x', Infinity],
        ['y', -Infinity], ['__proto__', 1], ['rotationStyle', 2]]) {
        extension.setProperty({...args, PROPERTY, VALUE}, util);
    }
    extension.goToXY({CONTAINER: 'A', X: 50, Y: Infinity}, util);
    extension.setRotationStyle({CONTAINER: 'A', STYLE: 'invalid'}, util);
    t.same(containers.serialize(), saved, 'invalid patches do not partially update a transform');
    extension.setProperty({...args, CONTAINER: 'missing'}, util);
    t.equal(extension.property({...args, CONTAINER: 'missing'}, util), 0);
    t.equal(extension.property({...args, PROPERTY: '__proto__'}, util), 0);
    vm.quit();
    t.end();
});

test('size changes saturate at both boundaries and recover on the next inward change', t => {
    const {vm, add, extension} = setup();
    const target = add('A//one');
    vm.setSpriteFolderContainer('A', true);
    const args = {CONTAINER: 'A', PROPERTY: 'size'};
    const util = {target};
    extension.changeProperty({...args, VALUE: -200}, util);
    t.equal(extension.property(args, util), 0.01);
    extension.changeProperty({...args, VALUE: 1}, util);
    t.equal(extension.property(args, util), 1.01);
    extension.setProperty({...args, VALUE: 20000}, util);
    t.equal(extension.property(args, util), 10000);
    extension.changeProperty({...args, VALUE: -1}, util);
    t.equal(extension.property(args, util), 9999);
    t.ok(vm.setSpriteContainerTransform('A', {x: 5, size: 0}), 'API clamps the same way as blocks');
    t.same([extension.property(args, util), extension.property({...args, PROPERTY: 'x'}, util)], [0.01, 5]);
    vm.quit();
    t.end();
});

test('world reporters compose nested transforms, reflections and live clone state', t => {
    const {vm, add, extension, containers} = setup();
    const target = add('A//B//one');
    const outside = add('outside');
    const stage = add('stage');
    stage.isStage = true;
    target.setXY(10, 20);
    target.setDirection(90);
    target.size = 150;
    vm.setSpriteFolderContainer('A', true);
    vm.setSpriteFolderContainer('A//B', true);
    vm.setSpriteContainerTransform('A', {x: 100, y: 50, size: 200, direction: 180});
    vm.setSpriteContainerTransform('A//B', {x: 5, y: 10, size: 50});
    const values = (sprite, TARGET = '_myself_') => ['x', 'y', 'direction', 'size'].map(PROPERTY =>
        extension.targetProperty({SPACE: ContainerOption.STAGE, PROPERTY, TARGET}, {target: sprite}));
    const near = (actual, expected) => actual.forEach((value, i) => t.ok(Math.abs(value - expected[i]) < 1e-8));
    near(values(target), [140, 30, 180, 150]);
    t.same([target.x, target.y, target.direction, target.size], [10, 20, 90, 150], 'local values unchanged');
    target.setRotationStyle("don't rotate");
    near(values(target), [140, 30, 180, 150]);
    vm.setSpriteContainerTransform('A', {rotationStyle: 'left-right', direction: -90});
    near(values(target), [80, 90, -90, 150]);
    const clone = containers.createClone('A//B')[0];
    containers.setTransform(containers.getContainingContainer(clone).id, {x: 20});
    near(values(clone), [50, 90, -90, 150]);
    near(values(clone, target.getName()), [80, 90, -90, 150]);
    near(values(stage, target.getName()), [80, 90, -90, 150]);
    near(values(outside, target.getName()), [80, 90, -90, 150]);
    near(values(target), [80, 90, -90, 150]);
    near(values(outside), [0, 0, 90, 100]);
    t.same(values(stage), [0, 0, 0, 0]);
    t.same(values(target, 'missing'), [0, 0, 0, 0]);
    t.same(values(target, '_stage_'), [0, 0, 0, 0]);
    t.equal(extension.targetProperty({SPACE: ContainerOption.STAGE,
        PROPERTY: 'invalid',
        TARGET: target.getName()}, {target}), 0);
    const numericName = add('123');
    numericName.setXY(42, 0);
    t.equal(extension.targetProperty({SPACE: ContainerOption.STAGE, PROPERTY: 'x', TARGET: 123}, {target: stage}), 42,
        'reporter inputs are cast to sprite names');
    t.match(vm.runtime.getBlocksXML(stage).find(category => category.id === 'containers').xml,
        'containers_targetProperty', 'stage scripts can query other sprites');
    vm.quit();
    t.end();
});

test('world setters invert nested transforms and preserve other members and world coordinates', t => {
    const {vm, add, extension, containers, renderer} = setup();
    renderer.getCurrentSkinSize = () => [100, 100];
    const target = add('A//B//one');
    const sibling = add('A//B//two');
    vm.setSpriteFolderContainer('A', true);
    vm.setSpriteFolderContainer('A//B', true);
    vm.setSpriteContainerTransform('A', {x: 100, y: 50, size: 200, direction: 180});
    vm.setSpriteContainerTransform('A//B', {x: 5, y: 10, size: 50});
    target.setXY(10, 20);
    const saved = containers.serialize();
    const near = (actual, expected) => actual.forEach((value, i) =>
        t.ok(Math.abs(value - expected[i]) < 1e-8, `${value} is near ${expected[i]}`));
    const values = sprite => [...sprite.getWorldPosition(), sprite.getWorldDirection(), sprite.getWorldSize()];
    const siblingBefore = values(sibling);
    const set = (PROPERTY, VALUE, sprite = target) => extension.setWorldProperty({PROPERTY, VALUE}, {target: sprite});
    set('x', '170');
    near(values(target), [170, 30, 180, 100]);
    near([target.x, target.y], [10, 50]);
    set('y', -10);
    near(values(target), [170, -10, 180, 100]);
    near([target.x, target.y], [50, 50]);
    set('direction', 450);
    near([target.direction, target.getWorldDirection()], [0, 90]);
    vm.setSpriteContainerTransform('A//B', {size: 100});
    set('size', 180);
    near([target.size, target.getWorldSize()], [90, 180]);
    vm.setSpriteContainerTransform('A//B', {size: 50});
    t.same(containers.serialize(), saved, 'world setters leave container transforms untouched');
    near(values(sibling), siblingBefore);
    vm.setSpriteContainerTransform('A', {rotationStyle: 'left-right', direction: -90});
    set('x', 60);
    near([target.x, target.y], [30, 50]);
    for (const rotationStyle of ['all around', 'left-right', "don't rotate"]) {
        target.setRotationStyle(rotationStyle);
        set('direction', 30);
        near([target.direction, target.getWorldDirection()], [-30, 30]);
    }
    const clone = containers.createClone('A//B').find(member => member.sprite === target.sprite);
    containers.setTransform(containers.getContainingContainer(clone).id, {x: 20, size: 200, direction: 127});
    const original = values(target);
    for (const [PROPERTY, VALUE] of [['x', 15], ['y', -25], ['direction', -135], ['size', 240]]) {
        set(PROPERTY, VALUE, clone);
    }
    near(values(clone), [15, -25, -135, 240]);
    near(values(target), original);
    t.same(renderer._allDrawables[clone.drawableID]._position, [clone.x, clone.y],
        'position is updated through the renderer');
    vm.quit();
    t.end();
});

test('world setters retain native constraints, numeric casting and self-only palette semantics', t => {
    const {vm, add, extension, renderer} = setup();
    renderer.getCurrentSkinSize = () => [100, 100];
    const target = add('outside');
    const stage = add('stage');
    stage.isStage = true;
    const set = (PROPERTY, VALUE, sprite = target) => extension.setWorldProperty({PROPERTY, VALUE}, {target: sprite});
    const values = sprite => [sprite.x, sprite.y, sprite.direction, sprite.size];
    for (const [PROPERTY, VALUE] of [['x', 45], ['y', -20], ['direction', -45], ['size', 200]]) {
        set(PROPERTY, VALUE);
        set(PROPERTY, VALUE, stage);
    }
    t.same(values(target), [45, -20, -45, 200], 'uncontained sprites use ordinary stage values');
    t.same(values(stage), [0, 0, 90, 100], 'stage execution is a no-op');
    const before = values(target);
    for (const PROPERTY of ['x', 'y', 'direction', 'size']) {
        for (const VALUE of [Infinity, -Infinity, 'Infinity']) set(PROPERTY, VALUE);
    }
    set('__proto__', 50);
    t.same(values(target), before, 'non-finite inputs and unknown properties are ignored');
    set('x', 'not a number');
    t.equal(target.x, 0, 'Scratch numeric casting maps non-numeric strings to zero');
    target.dragging = true;
    set('y', 60);
    t.equal(target.y, -20, 'script movement respects dragging');
    target.dragging = false;
    renderer.getFencedPositionOfDrawable = (id, position) => [Math.min(position[0], 100), position[1]];
    set('x', 200);
    t.equal(target.x, 100, 'movement uses the existing fencing path');
    vm.renameSprite(target.id, 'A//one');
    vm.setSpriteFolderContainer('A', true);
    vm.setSpriteContainerTransform('A', {size: 200});
    set('size', 0);
    t.equal(target.getWorldSize(), 10, 'native minimum size is retained');
    set('size', 10000);
    t.equal(target.getWorldSize(), 1080, 'native maximum size is retained');
    vm.setRuntimeOptions({fencing: false});
    set('size', 10000);
    t.equal(target.getWorldSize(), 10000, 'disabling fencing also disables size limits');
    const block = extension.getInfo().blocks.find(info => info.opcode === 'setWorldProperty');
    t.same(Object.keys(block.arguments), ['PROPERTY', 'VALUE'], 'the setter has no target selector');
    t.match(vm.runtime.getBlocksXML(target).find(category => category.id === 'containers').xml,
        'containers_setWorldProperty', 'the setter is in the sprite palette');
    t.notMatch(vm.runtime.getBlocksXML(stage).find(category => category.id === 'containers').xml,
        'containers_setWorldProperty', 'the setter is hidden on the stage');
    vm.quit();
    t.end();
});

test('target menus omit the edited sprite and preserve shared named choices', async t => {
    const {vm, add, extension} = setup();
    t.teardown(() => vm.quit());
    const options = () => extension.getPositionTargets().map(item => item.value);
    t.same(options(), ['_mouse_', '_myself_']);
    const stage = add('stage');
    stage.isStage = true;
    const target = add('A//one');
    const other = add('B//two');
    vm.setSpriteFolderContainer('A', true);
    vm.runtime.setEditingTarget(target);
    t.same(options(), ['_mouse_', '_myself_', 'B//two']);
    const clone = target.makeClone();
    vm.runtime.addTarget(clone);
    vm.runtime.setEditingTarget(clone);
    t.same(options(), ['_mouse_', '_myself_', 'B//two'], 'editing a clone also excludes its original sprite');
    vm.runtime.setEditingTarget(stage);
    t.same(options(), ['_mouse_', '_myself_', 'A//one', 'B//two']);
    for (const [id, opcode, field, value] of [
        ['named', 'containers_menu_positionTargets', 'positionTargets', 'B//two'],
        ['self', 'containers_menu_positionTargets', 'positionTargets', '_myself_'],
        ['mouse', 'containers_menu_positionTargets', 'positionTargets', '_mouse_'],
        ['literal', 'text', 'TEXT', 'B//two']
    ]) {
        target.blocks.createBlock({id,
            opcode,
            fields: {[field]: {name: field, value}},
            inputs: {},
            topLevel: true,
            shadow: true,
            parent: null,
            next: null});
    }
    vm.renameSprite(other.id, 'C//renamed');
    t.same(options(), ['_mouse_', '_myself_', 'A//one', 'C//renamed']);
    t.equal(target.blocks.getBlock('named').fields.positionTargets.value, 'C//renamed');
    t.equal(target.blocks.getBlock('self').fields.positionTargets.value, '_myself_');
    t.equal(target.blocks.getBlock('mouse').fields.positionTargets.value, '_mouse_');
    t.equal(target.blocks.getBlock('literal').fields.TEXT.value, 'B//two');
    await vm.shareBlocksToTarget([target.blocks.getBlock('named')], other.id, target.id);
    const shared = Object.values(other.blocks._blocks)
        .find(block => block.opcode === 'containers_menu_positionTargets');
    t.equal(shared.fields.positionTargets.value, 'C//renamed',
        'sharing to the named sprite preserves its explicit name');
    vm.runtime.setEditingTarget(other);
    t.notOk(options().includes('C//renamed'), 'stored named selection remains excluded from the menu');
    await vm.shareBlocksToTarget([target.blocks.getBlock('self')], stage.id, target.id);
    t.equal(Object.values(stage.blocks._blocks)[0].fields.positionTargets.value, '_myself_',
        'relative choices survive sharing to the stage');
});

test('container events work without target updates, coalesce per frame, and clear with the project', t => {
    const {vm, add, extension} = setup();
    const stage = add('stage');
    stage.isStage = true;
    const target = add('A//one');
    const updates = [];
    let targetUpdates = 0;
    let projectChanges = 0;
    vm.on('containersUpdate', data => updates.push(data));
    vm.on('targetsUpdate', () => targetUpdates++);
    vm.on('PROJECT_CHANGED', () => projectChanges++);
    vm.setSpriteFolderContainer('A', true);
    t.same(updates.pop(), [{path: 'A', visible: true}]);
    t.equal(projectChanges, 1, 'editor conversion marks the project changed');
    vm.setSpriteContainerTransform('A', {x: 10});
    t.equal(updates.pop()[0].transform.x, 10, 'editor edits publish immediately');
    t.equal(targetUpdates, 0, 'no surrogate stage or sprite update');
    vm.runtime._refreshTargets = false;
    const changesBeforeRun = projectChanges;
    extension.setProperty({CONTAINER: 'A', PROPERTY: 'x', VALUE: 20}, {target});
    extension.hide({CONTAINER: 'A'}, {target});
    t.equal(updates.length, 0, 'script changes wait for a frame');
    // A renderer is unnecessary to verify the runtime event boundary.
    vm.runtime.renderer = null;
    vm.runtime._step();
    t.equal(updates.length, 1);
    t.equal(updates[0][0].transform.x, 20);
    t.notOk(updates[0][0].visible);
    t.equal(targetUpdates, 0);
    t.equal(projectChanges, changesBeforeRun, 'script updates preserve native project dirty semantics');
    vm.runtime._step();
    t.equal(updates.length, 1, 'idle frames do not publish again');
    vm.clear();
    t.same(updates[updates.length - 1], [], 'clearing a project publishes empty container state');
    vm.quit();
    t.end();
});

test('visibility is the selected container own state and layer operations preserve sibling semantics', t => {
    const {vm, renderer, add, extension} = setup();
    const target = add('A//N//one');
    vm.setSpriteFolderContainer('A', true);
    vm.setSpriteFolderContainer('A//N', true);
    const util = {target};
    extension.hide({CONTAINER: 'A'}, util);
    t.notOk(target.isEffectivelyVisible());
    t.ok(extension.isVisible({CONTAINER: ContainerOption.SELF}, util), 'parent hide preserves child flag');
    extension.hide({CONTAINER: ContainerOption.SELF}, util);
    extension.show({CONTAINER: 'A'}, util);
    t.notOk(target.isEffectivelyVisible());
    t.ok(target.visible);
    extension.show({CONTAINER: ContainerOption.SELF}, util);
    t.ok(target.isEffectivelyVisible());
    t.notOk(extension.isVisible({CONTAINER: 'missing'}, util));
    extension.goToLayer({CONTAINER: ContainerOption.SELF, LAYER: 'front'}, util);
    t.same(renderer.containerOrder, ['A//N', Infinity, 'sprite', false]);
    extension.goToLayer({CONTAINER: 'A', LAYER: 'back'}, util);
    t.same(renderer.containerOrder, ['A', -Infinity, 'sprite', false]);
    extension.moveLayers({CONTAINER: ContainerOption.SELF, DIRECTION: 'backward', LAYERS: 2.4}, util);
    t.same(renderer.containerOrder, ['A//N', -2, 'sprite', true]);
    extension.moveLayers({CONTAINER: 'A', DIRECTION: 'forward', LAYERS: Infinity}, util);
    t.same(renderer.containerOrder, ['A//N', -2, 'sprite', true]);
    vm.quit();
    t.end();
});

test('relative operations isolate container instances and group deletion stops only that subtree', t => {
    const {vm, add, extension, containers} = setup();
    const target = add('A//one');
    add('A//N//two');
    const outside = add('outside');
    vm.setSpriteFolderContainer('A', true);
    vm.setSpriteFolderContainer('A//N', true);
    extension.createClone({CONTAINER: 'A'}, {target: outside});
    const clones = vm.runtime.targets.filter(member => !member.isOriginal);
    const instance = containers.getContainingContainer(clones[0]).id;
    extension.setProperty({CONTAINER: ContainerOption.SELF, PROPERTY: 'x', VALUE: 80}, {target: clones[0]});
    t.equal(containers.get(instance).transform.x, 80);
    t.notOk(containers.get('A').transform, 'source container unchanged');
    extension.createClone({CONTAINER: ContainerOption.SELF}, {target: clones[0]});
    const other = vm.runtime.targets.filter(member => !member.isOriginal && !clones.includes(member));
    const otherID = containers.getContainingContainer(other[0]).id;
    t.equal(containers.get(otherID).transform.x, 80, 'relative cloning copies live instance state');
    extension.setProperty({CONTAINER: 'A', PROPERTY: 'y', VALUE: 50}, {target: clones[0]});
    t.equal(containers.get('A').transform.y, 50, 'named choices always resolve to the original');
    t.equal(containers.get(instance).transform.y, 0);
    const stopped = [];
    const stopForTarget = vm.runtime.stopForTarget.bind(vm.runtime);
    vm.runtime.stopForTarget = member => {
        stopped.push(member.id);
        stopForTarget(member);
    };
    extension.deleteClone({CONTAINER: ContainerOption.SELF}, {target});
    extension.deleteClone({CONTAINER: ContainerOption.SELF}, {target: outside});
    t.equal(vm.runtime._cloneCounter, 4, 'source and ordinary sprites cannot delete a container');
    extension.deleteClone({CONTAINER: ContainerOption.SELF}, {target: clones[0]});
    t.same([...new Set(stopped)].sort(), clones.map(member => member.id).sort(),
        'all deleted members have their threads stopped');
    t.equal(vm.runtime._cloneCounter, 2);
    t.notOk(containers.get(instance));
    t.ok(containers.get(otherID));
    t.ok(other.every(member => vm.runtime.targets.includes(member)));
    t.ok(vm.runtime.targets.includes(target));
    vm.quit();
    t.end();
});

test('nested instance deletion preserves its parent, siblings and source, including ordinary sprite clones', t => {
    const {vm, add, extension, containers} = setup();
    const root = add('A//one');
    const nested = add('A//N//two');
    vm.setSpriteFolderContainer('A', true);
    vm.setSpriteFolderContainer('A//N', true);
    const [rootClone, nestedClone] = containers.createClone('A');
    const siblings = containers.createClone('A');
    const extra = nestedClone.makeClone();
    vm.runtime.addTarget(extra);
    const nestedID = containers.getContainingContainer(nestedClone).id;
    extension.deleteClone({CONTAINER: ContainerOption.SELF}, {target: extra});
    t.notOk(containers.get(nestedID), 'whole nested instance is removed');
    t.ok(vm.runtime.targets.includes(rootClone), 'parent member survives');
    t.ok(siblings.every(member => vm.runtime.targets.includes(member)), 'independent sibling instance survives');
    t.ok(vm.runtime.targets.includes(root) && vm.runtime.targets.includes(nested), 'source members survive');
    t.equal(vm.runtime._cloneCounter, 3);
    const ordinary = nested.makeClone();
    vm.runtime.addTarget(ordinary);
    extension.deleteClone({CONTAINER: ContainerOption.SELF}, {target: ordinary});
    t.ok(vm.runtime.targets.includes(ordinary), 'a sprite clone in an original container cannot delete the source');
    extension.createClone({CONTAINER: ContainerOption.SELF}, {target: rootClone});
    t.equal(vm.runtime._cloneCounter, 5, 'copying the remaining parent does not resurrect the deleted subtree');
    vm.stopAll();
    t.equal(containers.cloneDefinitions.size, 0);
    vm.quit();
    t.end();
});

test('named clone deletion resolves only the executing member chain across nested independent instances', t => {
    for (const selection of ['Outer', 'Outer//Inner', ContainerOption.SELF]) {
        for (const independentInner of [false, true]) {
            for (const spriteClone of [false, true]) {
                const {vm, add, extension, containers} = setup();
                const root = add('Outer//one');
                const nested = add('Outer//Inner//two');
                vm.setSpriteFolderContainer('Outer', true);
                vm.setSpriteFolderContainer('Outer//Inner', true);
                const [rootClone, nestedClone] = containers.createClone('Outer');
                const siblings = containers.createClone('Outer');
                const innerID = containers.getContainingContainer(nestedClone).id;
                const extraInner = containers.createClone(innerID);
                const member = independentInner ? extraInner[0] : nestedClone;
                const extraMember = spriteClone ? member.makeClone() : member;
                if (spriteClone) vm.runtime.addTarget(extraMember);
                const selectedID = containers.getContainingContainer(member).id;
                extension.deleteClone({CONTAINER: selection}, {target: extraMember});
                const label = `${selection}, independent inner: ${independentInner}, sprite clone: ${spriteClone}`;
                t.notOk(vm.runtime.targets.includes(member), `${label}: selected inner member deleted`);
                t.notOk(vm.runtime.targets.includes(extraMember), `${label}: ordinary clone member deleted`);
                t.notOk(containers.get(selectedID), `${label}: selected inner instance removed`);
                t.equal(vm.runtime.targets.includes(rootClone), selection !== 'Outer', `${label}: parent membership`);
                const otherInner = independentInner ? nestedClone : extraInner[0];
                t.equal(vm.runtime.targets.includes(otherInner), selection !== 'Outer',
                    `${label}: sibling inner membership`);
                t.ok(siblings.every(target => vm.runtime.targets.includes(target)),
                    `${label}: other outer instance survives`);
                t.ok(vm.runtime.targets.includes(root) && vm.runtime.targets.includes(nested),
                    `${label}: originals survive`);
                t.equal(vm.runtime._cloneCounter, selection === 'Outer' ? 2 : 4, `${label}: exact subtree removed`);
                vm.quit();
            }
        }
    }
    t.end();
});

test('clone deletion ignores originals, absent ancestors and runtime IDs supplied as names', t => {
    const {vm, add, extension, containers} = setup();
    const root = add('Outer//one');
    const nested = add('Outer//Inner//two');
    const outside = add('outside');
    const stage = add('stage');
    stage.isStage = true;
    vm.setSpriteFolderContainer('Outer', true);
    vm.setSpriteFolderContainer('Outer//Inner', true);
    const innerClone = containers.createClone('Outer//Inner')[0];
    const [rootClone, nestedClone] = containers.createClone('Outer');
    const instanceID = containers.getContainingContainer(nestedClone).id;
    const ordinary = nested.makeClone();
    vm.runtime.addTarget(ordinary);
    const before = vm.runtime.targets.slice();
    for (const target of [root, nested, outside, stage, ordinary]) {
        for (const CONTAINER of ['Outer', 'Outer//Inner', ContainerOption.SELF, 'missing', instanceID]) {
            extension.deleteClone({CONTAINER}, {target});
        }
    }
    extension.deleteClone({CONTAINER: 'Outer'}, {target: innerClone});
    extension.deleteClone({CONTAINER: 'Outer//Inner'}, {target: rootClone});
    extension.deleteClone({CONTAINER: instanceID}, {target: nestedClone});
    extension.deleteClone({CONTAINER: 'missing'}, {target: nestedClone});
    t.same(vm.runtime.targets, before, 'no-op selections leave every target alive');
    t.equal(vm.runtime._cloneCounter, 5, 'no-op selections preserve clone count');
    extension.deleteClone({CONTAINER: ContainerOption.SELF}, {target: innerClone});
    t.notOk(vm.runtime.targets.includes(innerClone), 'relative deletion works beneath an original parent');
    t.ok(vm.runtime.targets.includes(rootClone) && vm.runtime.targets.includes(nestedClone),
        'relative deletion preserves the other outer instance');
    vm.quit();
    t.end();
});

test('creating a container loads the built-in once and emits reporter-compatible menu shadows', t => {
    const {vm, add} = setup();
    const target = add('A//one');
    t.ok(vm.extensionManager.isBuiltinExtension('containers'));
    t.notOk(vm.extensionManager.isExtensionLoaded('containers'), 'ordinary folder does not load the extension');
    vm.setSpriteFolderContainer('missing', true);
    vm.setSpriteFolderContainer('A', false);
    t.notOk(vm.extensionManager.isExtensionLoaded('containers'), 'failed or disabled conversion does not load it');
    let loads = 0;
    const load = vm.extensionManager.loadExtensionIdSync.bind(vm.extensionManager);
    vm.extensionManager.loadExtensionIdSync = id => {
        if (id === 'containers') loads++;
        load(id);
    };
    vm.setSpriteFolderContainer('A', true);
    t.ok(vm.extensionManager.isExtensionLoaded('containers'));
    vm.setSpriteFolderContainer('A', true);
    vm.setSpriteFolderContainer('A', false);
    vm.setSpriteFolderContainer('A', true);
    t.equal(loads, 1, 'repeated conversions reuse the registered extension');
    const xml = vm.runtime.getBlocksXML(target).find(category => category.id === 'containers').xml;
    t.match(xml, 'containers_menu_containers');
    for (const block of new Containers(vm.runtime).getInfo().blocks.filter(item => item.opcode)) {
        t.type(vm.runtime.getOpcodeFunction(`containers_${block.opcode}`), 'function');
    }
    const deletion = vm.runtime.getBlocksJSON().find(block => block && block.type === 'containers_deleteClone');
    t.equal(deletion.previousStatement, null, 'delete connects to a preceding command');
    t.notOk(Object.prototype.hasOwnProperty.call(deletion, 'nextStatement'), 'delete is a terminal block');
    t.ok(deletion.args0.some(argument => argument.name === 'CONTAINER' && argument.type === 'input_value'),
        'delete accepts a container menu or reporter');
    const deletionXML = xml.match(/<block type="containers_deleteClone"[\s\S]*?<\/block>/)[0];
    t.match(deletionXML, /<value name="CONTAINER"><shadow[^>]*>\s*<field[^>]*>_mycontainer_<\/field>/,
        'delete defaults to the containing container');
    vm.quit();
    t.end();
});

test('projects with containers but no blocks or extension declaration load and save the extension', async t => {
    const project = spriteContainers => ({
        targets: [true, false].map(isStage => ({isStage,
            name: isStage ? 'Stage' : 'A//one',
            variables: {},
            lists: {},
            broadcasts: {},
            blocks: {},
            comments: {},
            costumes: [],
            sounds: [],
            currentCostume: 0})),
        monitors: [],
        extensions: [],
        spriteContainers,
        meta: {semver: '3.0.0'}
    });
    for (const [metadata, expected] of [[[], false], [[{path: 'missing'}], false],
        [[{path: '//invalid'}], false], [[{path: 'A'}], true]]) {
        const vm = new VM();
        t.teardown(() => vm.quit());
        await vm.loadProject(project(metadata));
        t.equal(vm.extensionManager.isExtensionLoaded('containers'), expected, JSON.stringify(metadata));
        const saved = JSON.parse(vm.toJSON());
        t.equal(saved.extensions.includes('containers'), expected, 'saved dependency follows active containers');
        const target = vm.runtime.getSpriteTargetByName('A//one');
        t.notOk(JSON.parse(vm.toJSON(target.id)).extensions, 'sprite export does not carry project containers');
        if (expected) {
            const reloaded = new VM();
            t.teardown(() => reloaded.quit());
            await reloaded.loadProject(saved);
            t.ok(reloaded.extensionManager.isExtensionLoaded('containers'), 'round trip restores the extension');
            t.ok(reloaded.runtime.getBlocksXML(reloaded.editingTarget).some(category => category.id === 'containers'));
        }
    }
});

test('coordinate reporters convert complete points across nested, rotated and reflected frames', t => {
    const {vm, add, extension} = setup();
    t.teardown(() => vm.quit());
    const target = add('A//ordinary//B//one');
    const other = add('C//two');
    vm.setSpriteFolderContainer('A', true);
    vm.setSpriteFolderContainer('A//ordinary//B', true);
    vm.setSpriteFolderContainer('C', true);
    vm.setSpriteContainerTransform('A', {x: 100, y: 50, size: 200, direction: 180});
    vm.setSpriteContainerTransform('A//ordinary//B', {x: 5, y: 10, size: 50});
    vm.setSpriteContainerTransform('C', {x: -100, y: 30});
    target.setXY(10, 20);
    other.setXY(240, 0);
    const util = {target, ioQuery: (device, method) => (method === 'getScratchX' ? 140 : 30)};
    const values = (method, args, context = util) => ['x', 'y'].map(COORDINATE =>
        extension[method]({...args, COORDINATE, PROPERTY: COORDINATE}, context));
    const near = (actual, expected) => actual.forEach((value, i) =>
        t.ok(Math.abs(value - expected[i]) < 1e-8, `${value} is near ${expected[i]}`));
    const CONTAINER = ContainerOption.SELF;
    near(values('convertPoint', {FROM: CONTAINER, TO: ContainerOption.STAGE, X: 10, Y: 20}), [140, 30]);
    near(values('convertPoint', {FROM: ContainerOption.STAGE, TO: CONTAINER, X: 140, Y: 30}), [10, 20]);
    for (const TARGET of ['_mouse_', '_myself_', other.getName()]) {
        near(values('targetProperty', {SPACE: CONTAINER, TARGET}), [10, 20]);
    }
    near(values('targetProperty', {SPACE: 'C', TARGET: '_myself_'}), [240, 0]);
    near(values('convertPoint', {FROM: ContainerOption.STAGE, TO: CONTAINER, X: 140, Y: 40}), [0, 20]);
    near(values('convertPoint', {FROM: ContainerOption.STAGE, TO: CONTAINER, X: 150, Y: 30}), [10, 30]);
    vm.setSpriteContainerTransform('A', {direction: -90, rotationStyle: 'left-right'});
    near(values('convertPoint', {FROM: CONTAINER, TO: ContainerOption.STAGE, X: '10', Y: '20'}), [80, 90]);
    near(values('convertPoint', {FROM: ContainerOption.STAGE, TO: CONTAINER, X: 80, Y: 90}), [10, 20]);
    near(values('convertPoint', {FROM: 'A', TO: ContainerOption.STAGE, X: 5, Y: 10}), [90, 70]);
    t.end();
});

test('coordinate frames distinguish runtime instances, named originals and the stage fallback', t => {
    const {vm, add, extension, containers} = setup();
    t.teardown(() => vm.quit());
    const target = add('A//B//one');
    const outside = add('outside');
    const stage = add('stage');
    stage.isStage = true;
    vm.setSpriteFolderContainer('A', true);
    vm.setSpriteFolderContainer('A//B', true);
    vm.setSpriteContainerTransform('A', {x: 100, size: 200});
    vm.setSpriteContainerTransform('A//B', {x: 10});
    target.setXY(5, 0);
    const clone = containers.createClone('A')[0];
    const chain = containers.getTargetContainers(clone);
    containers.setTransform(chain[0].id, {x: -100});
    containers.setTransform(chain[1].id, {x: 20});
    const args = {TARGET: '_myself_', SPACE: ContainerOption.SELF, PROPERTY: 'x'};
    const read = patch => extension.targetProperty({...args, ...patch}, {target: clone});
    const from = {FROM: ContainerOption.SELF, TO: ContainerOption.STAGE, COORDINATE: 'x'};
    const to = {FROM: ContainerOption.STAGE, TO: ContainerOption.SELF, COORDINATE: 'x'};
    t.equal(read({}), 5, 'self in its actual instance');
    t.equal(read({TARGET: target.getName()}), 95, 'named sprite remains the original');
    t.equal(read({SPACE: 'A//B'}), -85, 'named frame remains the original');
    t.equal(extension.convertPoint({...from, X: 5, Y: 0}, {target: clone}), -50);
    for (const context of [outside, stage]) {
        t.equal(extension.convertPoint({...from, X: 23, Y: 9}, {target: context}), 23);
        t.equal(extension.convertPoint({...to, X: 23, Y: 9}, {target: context}), 23);
        t.equal(extension.targetProperty({...args, TARGET: target.getName()}, {target: context}), 130);
        vm.runtime.setEditingTarget(context);
        t.same(extension.getCoordinateSpaces().map(item => item.value),
            [ContainerOption.STAGE, ContainerOption.SELF, 'A', 'A//B'],
            'outside contexts include all named containers');
    }
    t.equal(extension.targetProperty(args, {target: stage}), 0, 'stage is not a sprite target');
    for (const SPACE of ['missing', chain[1].id, 'A//ordinary']) {
        t.equal(read({SPACE}), 0, 'invalid named frames do not silently select an instance');
    }
    t.equal(read({TARGET: 'missing'}), 0);
    t.equal(read({PROPERTY: 'invalid'}), 0);
    for (const direction of [from, to]) {
        for (const point of [{X: Infinity, Y: 0}, {X: 0, Y: '-Infinity'}]) {
            t.equal(extension.convertPoint({...direction, ...point}, {target}), 0);
        }
        t.equal(extension.convertPoint({...direction, X: 0, Y: 0, COORDINATE: 'invalid'}, {target}), 0);
    }
    for (const editing of [target, clone]) {
        vm.runtime.setEditingTarget(editing);
        t.same(extension.getCoordinateSpaces().map(item => item.value),
            [ContainerOption.STAGE, ContainerOption.SELF, 'A'], 'only the nearest container name is excluded');
        t.same(extension.getPositionTargets().map(item => item.value), ['_mouse_', '_myself_', 'outside']);
    }
    t.end();
});

test('stage xy movement is atomic for pen and respects native movement constraints', t => {
    const {vm, add, extension, renderer} = setup();
    t.teardown(() => vm.quit());
    const target = add('A//one');
    const stage = add('stage');
    stage.isStage = true;
    vm.setSpriteFolderContainer('A', true);
    vm.setSpriteContainerTransform('A', {x: 100, size: 200});
    const pen = new Pen(vm.runtime);
    pen._getPenLayerID = () => 1;
    const lines = [];
    renderer.penPoint = () => {};
    renderer.penLine = (id, attributes, ...xy) => lines.push(xy);
    pen._penDown(target);
    extension.goToWorldXY({X: '120', Y: '20'}, {target});
    t.same([target.x, target.y], [10, 10]);
    t.same(lines, [[100, 0, 120, 20]], 'one diagonal instead of two axis-aligned pen strokes');
    target.dragging = true;
    extension.goToWorldXY({X: 0, Y: 0}, {target});
    target.dragging = false;
    for (const point of [{X: Infinity, Y: 0}, {X: 0, Y: -Infinity}]) {
        extension.goToWorldXY(point, {target});
    }
    t.same([target.x, target.y], [10, 10]);
    t.equal(lines.length, 1, 'ignored moves emit no pen strokes');
    extension.goToWorldXY({X: 50, Y: 50}, {target: stage});
    t.same([stage.x, stage.y], [0, 0]);
    renderer.getFencedPositionOfDrawable = (id, position) => [Math.min(position[0], 20), position[1]];
    extension.goToWorldXY({X: 200, Y: 30}, {target});
    t.same(target.getWorldPosition(), [140, 30], 'native fencing remains in force');
    extension.goToWorldXY({X: 'not a number', Y: 0}, {target});
    t.same(target.getWorldPosition(), [0, 0], 'Scratch number casting is preserved');
    const spriteXML = vm.runtime.getBlocksXML(target).find(category => category.id === 'containers').xml;
    const stageXML = vm.runtime.getBlocksXML(stage).find(category => category.id === 'containers').xml;
    t.match(spriteXML, 'containers_goToWorldXY');
    t.notMatch(stageXML, 'containers_goToWorldXY');
    for (const opcode of ['targetProperty', 'convertPoint']) {
        t.match(stageXML, `containers_${opcode}`, 'stage scripts can convert named frames');
    }
    t.end();
});

test('merged property query and point conversion use the selected coordinate frame', t => {
    const {vm, add, extension, containers} = setup();
    t.teardown(() => vm.quit());
    const target = add('A//N//one');
    add('_stage_//reserved-name');
    vm.setSpriteFolderContainer('A', true);
    vm.setSpriteFolderContainer('A//N', true);
    vm.setSpriteFolderContainer('_stage_', true);
    vm.setSpriteContainerTransform('A', {x: 100, y: 50, size: 200, direction: 180});
    vm.setSpriteContainerTransform('A//N', {x: 5, y: 10, size: 50});
    vm.setSpriteContainerTransform('_stage_', {x: 200});
    target.setXY(10, 20);
    target.setDirection(30);
    target.size = 150;
    const util = {target, ioQuery: (device, method) => (method === 'getScratchX' ? 140 : 30)};
    const near = (actual, expected) => actual.forEach((value, i) =>
        t.ok(Math.abs(value - expected[i]) < 1e-8, `${value} should equal ${expected[i]}`));
    const properties = (SPACE, TARGET = '_myself_', context = util) => ['x', 'y', 'direction', 'size'].map(PROPERTY =>
        extension.targetProperty({SPACE, TARGET, PROPERTY}, context));
    const convert = (FROM, TO, X, Y, context = util) => ['x', 'y'].map(COORDINATE =>
        extension.convertPoint({FROM, TO, X, Y, COORDINATE}, context));
    near(properties(ContainerOption.STAGE), [140, 30, 120, 150]);
    near(properties(ContainerOption.SELF), [10, 20, 30, 150]);
    near(properties('A'), [10, 20, 30, 75]);
    near(properties(ContainerOption.SELF, '_mouse_'), [10, 20, 0, 0]);
    near(convert(ContainerOption.SELF, ContainerOption.STAGE, 10, 20), [140, 30]);
    near(convert(ContainerOption.STAGE, ContainerOption.SELF, 140, 30), [10, 20]);
    near(convert('A//N', 'A', 10, 20), [10, 20]);
    near(convert('A', 'A', 12, 34), [12, 34]);
    near(convert('_stage_', ContainerOption.STAGE, 5, 6), [205, 6]);
    vm.setSpriteContainerTransform('A', {direction: -90, rotationStyle: 'left-right'});
    near(properties(ContainerOption.STAGE), [80, 90, -30, 150]);
    near(properties(ContainerOption.SELF), [10, 20, 30, 150]);
    const clone = containers.createClone('A')[0];
    const chain = containers.getTargetContainers(clone);
    containers.setTransform(chain[0].id, {x: -100, size: 400});
    near(properties(ContainerOption.SELF, '_myself_', {target: clone}), [10, 20, 30, 150]);
    near(properties('A//N', '_myself_', {target: clone}), [230, 60, 30, 300]);
    near(convert(ContainerOption.SELF, 'A//N', 10, 20, {target: clone}), [230, 60]);
    for (const invalid of ['missing', chain[0].id]) {
        near(properties(invalid), [0, 0, 0, 0]);
        near(convert(invalid, ContainerOption.STAGE, 10, 20), [0, 0]);
        near(convert(ContainerOption.STAGE, invalid, 10, 20), [0, 0]);
    }
    near(properties(ContainerOption.STAGE, 'missing'), [0, 0, 0, 0]);
    near(convert(ContainerOption.STAGE, 'A', Infinity, 20), [0, 0]);
    const xml = vm.runtime.getBlocksXML(target).find(category => category.id === 'containers').xml;
    for (const opcode of ['worldProperty', 'positionInContainer', 'pointToStage', 'pointToContainer']) {
        t.notMatch(xml, `containers_${opcode}`, 'removed blocks are absent from the palette');
        t.equal(vm.runtime.getOpcodeFunction(`containers_${opcode}`), undefined, 'no legacy execution entry');
        t.equal(extension[opcode], undefined, 'legacy implementation removed');
        t.notOk(extension.getInfo().blocks.some(block => block.opcode === opcode), 'legacy definition removed');
    }
    t.same(extension.getCoordinateSpaces().map(item => item.value),
        [ContainerOption.STAGE, ContainerOption.SELF, 'A', 'A//N', '_stage_']);
    t.end();
});

test('dependent property menu filters fixed mouse selections and preserves dynamic selections', t => {
    const {vm, add, extension} = setup();
    t.teardown(() => vm.quit());
    const target = add('A//one');
    vm.setSpriteFolderContainer('A', true);
    const options = value => extension.getTargetProperties(target.id, {TARGET: value}).map(item => item.value);
    t.same(options('_mouse_'), ['x', 'y']);
    for (const value of ['_myself_', target.getName(), undefined, null]) {
        t.same(options(value), ['x', 'y', 'size', 'direction']);
    }
    const updates = (value, property) => vm.runtime._getDependentMenuUpdates(
        'containers_targetProperty', 'TARGET', 'positionTargets', value,
        {PROPERTY: {name: 'PROPERTY', value: property}});
    t.same(updates(undefined, 'direction'), {}, 'connecting a reporter retains direction');
    t.same(updates(undefined, 'size'), {}, 'connecting a reporter retains size');
    t.same(updates('_mouse_', 'direction'), {PROPERTY: 'x'}, 'fixed mouse normalizes an unsupported property');
    t.same(updates('_mouse_', 'y'), {}, 'fixed mouse retains valid coordinates');
    const source = target.blocks;
    source.createBlock({id: 'frame',
        opcode: 'containers_menu_coordinateSpaces',
        fields: {coordinateSpaces: {name: 'coordinateSpaces', value: 'A'}},
        inputs: {},
        next: null,
        parent: null});
    source.createBlock({id: 'stage-space',
        opcode: 'containers_menu_coordinateSpaces',
        fields: {coordinateSpaces: {name: 'coordinateSpaces', value: ContainerOption.STAGE}},
        inputs: {},
        next: null,
        parent: null});
    source.updateContainerReferences(new Map([['A', 'B']]));
    t.equal(source.getBlock('frame').fields.coordinateSpaces.value, 'B');
    t.equal(source.getBlock('stage-space').fields.coordinateSpaces.value, ContainerOption.STAGE);
    t.end();
});
