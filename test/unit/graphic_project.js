const {test} = require('tap');
const Storage = require('scratch-storage');
const JSZip = require('@turbowarp/jszip');
const VM = require('../../src/virtual-machine');
const template = require('../../src/components/templates');
const {deserializeStandaloneBlocks} = require('../../src/serialization/sb3');

const legacyURL = 'https://extensions.turbowarp.org/stretch.js';
const savedOpcodes = projectData => Object.values(projectData.targets[1].blocks).map(b => b.opcode)
    .sort();
const block = opcode => ({opcode,
    parent: null,
    next: null,
    inputs: {},
    fields: {},
    shadow: false,
    topLevel: true,
    x: 10,
    y: 10});

const newVM = t => {
    const vm = new VM();
    t.teardown(() => vm.quit());
    vm.attachStorage(new Storage());
    return vm;
};

const project = (blocks, extra = {}) => {
    const {sprite, assets} = template('button', new Storage(), 'A//Sprite');
    delete sprite.component;
    const stage = {...sprite, name: 'Stage', isStage: true, layerOrder: 0};
    const targets = [stage, {...sprite, blocks, layerOrder: 1}];
    const zip = new JSZip();
    const data = {targets, meta: {semver: '3.0.0'}, monitors: [], extensions: [], ...extra};
    zip.file('project.json', JSON.stringify(data));
    for (const asset of assets) zip.file(`${asset.assetId}.${asset.dataFormat}`, asset.data);
    return zip.generateAsync({type: 'uint8array'});
};

test('an external stretch extension still requires permission even with native stretch loaded', async t => {
    const vm = newVM(t);
    vm.extensionManager.loadExtensionIdSync('blockdiastretch');
    const requests = [];
    vm.securityManager.canLoadExtensionFromProject = url => {
        requests.push(url);
        return false;
    };
    const bytes = await project({legacy: block('stretch_setStretch')}, {extensionURLs: {stretch: legacyURL}});
    await t.rejects(vm.loadProject(bytes), /Permission to load extension denied: stretch/);
    t.same(requests, [legacyURL]);
    t.notOk(vm.extensionManager.isExtensionLoaded('stretch'));
});

test('external and native stretch can run together and keep their IDs and URL after saving', async t => {
    // Simulate the script registration using the real unsandboxed loader, without downloading a script.
    const originalDocument = global.document;
    const originalScratch = global.Scratch;
    const originalExtensions = global.ScratchExtensions;
    t.teardown(() => {
        global.document = originalDocument;
        global.Scratch = originalScratch;
        global.ScratchExtensions = originalExtensions;
    });
    global.document = {
        createElement: () => ({}),
        body: {appendChild: script => {
            t.equal(script.src, legacyURL);
            setImmediate(() => global.Scratch.extensions.register({
                getInfo: () => ({id: 'stretch', blocks: [{opcode: 'setStretch', blockType: 'command'}]}),
                setStretch: () => 'legacy'
            }));
        }}
    };
    let bytes = await project({legacy: block('stretch_setStretch'), native: block('blockdiastretch_set')},
        {extensionURLs: {stretch: legacyURL}});
    for (let pass = 0; pass < 2; pass++) {
        const vm = newVM(t);
        vm.securityManager.canLoadExtensionFromProject = url => url === legacyURL;
        vm.securityManager.getSandboxMode = () => 'unsandboxed';
        await vm.loadProject(bytes);
        t.equal(vm.runtime.getOpcodeFunction('stretch_setStretch')({}, {}), 'legacy');
        t.type(vm.runtime.getOpcodeFunction('blockdiastretch_set'), 'function');
        bytes = await vm.saveProjectSb3('nodebuffer');
        const saved = JSON.parse(await (await JSZip.loadAsync(bytes)).file('project.json').async('string'));
        t.same(saved.extensionURLs, {stretch: legacyURL});
        t.same(saved.extensions.sort(), ['blockdiastretch', 'stretch']);
        t.same(savedOpcodes(saved), ['blockdiastretch_set', 'stretch_setStretch']);
    }
});

test('only recognized preview stretch opcodes without an external URL migrate in projects and backpacks', async t => {
    const vm = newVM(t);
    const blocks = {
        native: {...block('stretch_set'), inputs: {TARGET: [1, 'target']}},
        target: {...block('stretch_menu_objects'),
            shadow: true,
            parent: 'native',
            topLevel: false,
            fields: {objects: ['_myself_', null]}}
    };
    await vm.loadProject(await project(blocks, {extensions: ['stretch']}));
    const saved = JSON.parse(vm.toJSON());
    t.same(saved.extensions, ['blockdiastretch']);
    t.notOk(saved.extensionURLs);
    t.same(savedOpcodes(saved), ['blockdiastretch_menu_objects', 'blockdiastretch_set']);
    const list = [blocks.native, blocks.target, block('stretch_setStretch')];
    t.same(deserializeStandaloneBlocks(list).blocks.map(b => b.opcode),
        ['blockdiastretch_set', 'blockdiastretch_menu_objects', 'stretch_setStretch']);
    t.equal(list[0].opcode, 'stretch_set', 'do not mutate the backpack item');
    const external = deserializeStandaloneBlocks({blocks: list, extensionURLs: {stretch: legacyURL}});
    t.same(external.blocks, list);
    t.equal(external.extensionURLs.get('stretch'), legacyURL);
});

test('malformed and unreferenced container metadata do not break project loading', async t => {
    const stretch = {x: 150, y: 50};
    for (const spriteContainers of [{}, [null], [null, {path: 'orphan', stretch}]]) {
        const vm = newVM(t);
        await vm.loadProject(await project({}, {spriteContainers}));
        t.equal(vm.editingTarget.getName(), 'A//Sprite');
        t.notOk(vm.extensionManager.isExtensionLoaded('blockdiastretch'));
        t.notOk(vm.extensionManager.isExtensionLoaded('containers'));
    }
    const vm = newVM(t);
    await vm.loadProject(await project({}, {spriteContainers: [null, {path: 'A', stretch}]}));
    t.ok(vm.extensionManager.isExtensionLoaded('blockdiastretch'));
    t.ok(vm.extensionManager.isExtensionLoaded('containers'));
    t.same(JSON.parse(vm.toJSON()).spriteContainers[0].stretch, stretch);
});

test('editor geometry and stretch changes mark only original containers as unsaved', async t => {
    const vm = newVM(t);
    await vm.loadProject(await project({}));
    vm.setSpriteFolderContainer('A', true);
    const containers = vm.runtime.spriteContainers;
    const [member] = containers.createClone('A', {startHats: false});
    const clone = containers.getContainingContainer(member).id;
    let count = 0;
    vm.on('PROJECT_CHANGED', () => count++);
    const stretch = {x: 125, y: 80};
    const geometry = {frame: {x: 0, y: 0, width: 100, height: 60}};
    t.ok(vm.setSpriteContainerStretch('A', stretch));
    t.equal(count, 1);
    t.ok(vm.setSpriteContainerGeometry('A', geometry));
    t.equal(count, 2);
    t.ok(vm.setSpriteContainerStretch(clone, stretch));
    t.ok(vm.setSpriteContainerGeometry(clone, geometry));
    t.notOk(vm.setSpriteContainerStretch('A', {x: NaN, y: 50}));
    t.notOk(vm.setSpriteContainerGeometry('A', {frame: null}));
    t.equal(count, 2, 'clone-only and rejected edits do not dirty the project');
});
