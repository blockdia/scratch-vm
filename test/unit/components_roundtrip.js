const test = require('tap').test;
const VM = require('../../src/virtual-machine');
const Storage = require('scratch-storage');
const JSZip = require('@turbowarp/jszip');
const template = require('../../src/components/templates');
const ComponentRenderer = require('../fixtures/component-renderer');

const loadProject = async (t, configureToggle) => {
    const vm = new VM();
    t.teardown(() => vm.quit());
    vm.attachStorage(new Storage());
    vm.attachRenderer(new ComponentRenderer());
    const {sprite: stage, assets} = template('button', vm.runtime.storage, 'Stage');
    stage.isStage = true;
    delete stage.component;
    const targets = [stage];
    if (configureToggle) {
        const toggle = template('toggle', vm.runtime.storage, 'Toggle');
        configureToggle(toggle.sprite.component, vm.renderer);
        targets.push(toggle.sprite);
        assets.push(...toggle.assets);
    }
    const initial = new JSZip();
    initial.file('project.json', JSON.stringify({targets,
        meta: {semver: '3.0.0'},
        monitors: [],
        extensions: []}));
    for (const asset of assets) initial.file(`${asset.assetId}.${asset.dataFormat}`, asset.data);
    await vm.loadProject(await initial.generateAsync({type: 'uint8array'}));
    return vm;
};

test('template creation, project reload and extension registration', async t => {
    const vm = await loadProject(t);
    for (const type of ['slider', 'button', 'toggle', 'progress']) {
        await vm.addComponent(type, type);
        t.equal(vm.editingTarget.component.type, type);
        t.ok(vm.editingTarget.componentController);
    }
    t.notOk(vm.runtime.getOpcodeFunction('components_setValue'), 'removed shortcut opcode is not registered');
    t.notOk(vm.runtime.getOpcodeFunction('components_whenValueChanged'), 'removed value hat is not registered');
    const expected = {
        slider: [],
        progress: [],
        button: ['whenClicked'],
        toggle: ['whenStateChanged']
    };
    const selfOpcodes = Object.values(expected).flat();
    for (const target of vm.runtime.targets) {
        const xml = vm.runtime.getBlocksXML(target).find(category => category.id === 'components').xml;
        for (const opcode of selfOpcodes) {
            t.equal(xml.includes(`type="components_${opcode}"`),
                Boolean(target.component && expected[target.component.type].includes(opcode)),
                `${target.getName()}: ${opcode}`);
        }
        t.ok(xml.includes('components_menu_numericTargets'), 'standard dropdown shadow');
        t.ok(xml.includes('components_targetProperty'), 'cross-component blocks available to stage and sprites');
        t.notMatch(xml, /^<category[^>]*><sep/, 'no leading separator');
        t.notMatch(xml, /<sep[^>]*\/><sep/, 'no adjacent separators');
    }
    const allDefinitions = vm.runtime.getBlocksJSON();
    t.ok(allDefinitions.some(block => block && block.type === 'components_whenStateChanged'),
        'filtering does not unregister blocks in existing scripts');
    for (const opcode of ['value', 'changeValue', 'setValue', 'whenValueChanged', 'isChecked', 'setChecked']) {
        t.notOk(allDefinitions.some(block => block && block.type === `components_${opcode}`),
            `${opcode} shortcut definition is removed`);
    }
    const slider = vm.runtime.targets.find(target => target.component && target.component.type === 'slider');
    vm.setComponentCostume(slider.id, 'thumb', 'fill');
    t.equal(slider.component.parts.find(part => part.name === 'thumb').costume, 'fill');
    const before = JSON.stringify(slider.component);
    t.throws(() => vm.setComponentCostume(slider.id, 'thumb', 'missing'));
    t.throws(() => vm.setComponentCostume(slider.id, 'missing', 'fill'));
    t.equal(JSON.stringify(slider.component), before, 'invalid binding does not mutate the component');
    const toggle = vm.runtime.targets.find(target => target.component && target.component.type === 'toggle');
    t.same(toggle.getCostumes().map(costume => costume.name), ['off', 'on']);
    t.same(toggle.component.parts.map(part => part.name), ['off', 'on']);
    toggle.renameCostume(0, 'closed');
    t.equal(toggle.component.parts[0].costume, 'closed', 'renaming preserves the off binding');
    vm.setComponentCostume(toggle.id, 'on', 'closed');
    t.equal(toggle.component.parts[1].costume, 'closed', 'on costume can be rebound by name');
    vm.setComponentCostume(toggle.id, 'on', 'on');
    vm.setComponentProperties(toggle.id, {checked: true});
    const json = vm.toJSON();
    const config = JSON.parse(json).targets.map(target => target.component);
    for (const component of config.filter(Boolean)) {
        for (const part of component.parts) {
            t.same(Object.keys(part).sort(), ['costume', 'name'], 'saved parts contain only costume bindings');
        }
    }
    const assetIds = vm.runtime.targets.map(target => target.getCostumes().map(costume => costume.assetId));
    const saved = await vm.saveProjectSb3();
    await vm.loadProject(await saved.arrayBuffer());
    t.same(vm.runtime.targets.map(target => target.getCostumes().map(costume => costume.assetId)), assetIds);
    t.same(vm.runtime.targets.map(target => target.component), config);
    t.ok(vm.runtime.targets.every(target => target.isStage || target.componentController));
});

test('a toggle without track metadata still handles clicks after loading', async t => {
    const vm = await loadProject(t, component => {
        delete component.metadata;
    });
    const target = vm.editingTarget;
    t.ok(target.componentController);
    vm.renderer.pick = () => target.drawableID;
    const click = {x: 240, y: 180, canvasWidth: 480, canvasHeight: 360};
    vm.postIOData('mouse', {...click, isDown: true});
    vm.postIOData('mouse', {...click, isDown: false});
    t.equal(target.component.properties.checked, true);
});

test('component setup failure releases the group and leaves a working sprite', async t => {
    const vm = await loadProject(t, (component, renderer) => {
        renderer.updateDrawableClipPlane = () => {
            delete renderer.updateDrawableClipPlane;
            throw new Error('Clip plane failed');
        };
    });
    const target = vm.editingTarget;
    t.equal(target.componentError, 'Clip plane failed');
    t.equal(target.componentController, null);
    t.equal(vm.renderer._drawableGroups.size, 0);
    t.equal(vm.renderer._allDrawables.filter(Boolean).length, 2, 'only the stage and sprite remain');
    target.setXY(12, 34);
    t.same(vm.renderer._allDrawables[target.drawableID]._position, [12, 34]);
});

test('duplicating a disabled component preserves the error and safe reporter behavior', async t => {
    const vm = await loadProject(t, component => {
        delete component.properties;
        delete component.parts;
    });
    const original = vm.editingTarget;
    t.equal(original.componentError, 'Invalid component properties');
    await vm.duplicateSprite(original.id);
    const copy = vm.editingTarget;
    t.not(copy.id, original.id);
    t.equal(copy.componentError, original.componentError);
    t.equal(copy.componentController, null);
    t.same(copy.component, original.component);
    const checked = vm.runtime.getOpcodeFunction('components_targetIsChecked');
    t.equal(checked({TARGET: '_myself_'}, {target: copy}), false);
    const margins = {left: 2, right: 3, top: 4, bottom: 5};
    copy.setNineSliceMargins(margins);
    copy.setNineSliceMargins({...margins, left: 6}, 'off');
    t.same(copy.getCostumes()[copy.currentCostume].nineSlice, margins, 'only ordinary sprite borders apply');
});
