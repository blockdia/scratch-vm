const test = require('tap').test;
const VM = require('../../src/virtual-machine');
const Sprite = require('../../src/sprites/sprite');

// Run the actual reporter inside an assignment so a non-finite result cannot hide
// behind the monitor's display formatting or a conversion when saving the project.
const distanceScript = (source, destination) => {
    source.createVariable('d', 'distance', '', false);
    source.blocks.createBlock({id: 'set',
        opcode: 'data_setvariableto',
        parent: null,
        next: null,
        topLevel: true,
        shadow: false,
        inputs: {VALUE: {name: 'VALUE', block: 'distance'}},
        fields: {VARIABLE: {name: 'VARIABLE', value: 'distance', id: 'd'}}});
    source.blocks.createBlock({id: 'distance',
        opcode: 'sensing_distanceto',
        parent: 'set',
        next: null,
        topLevel: false,
        shadow: false,
        inputs: {DISTANCETOMENU: {name: 'DISTANCETOMENU', block: 'menu', shadow: 'menu'}},
        fields: {}});
    source.blocks.createBlock({id: 'menu',
        opcode: 'sensing_distancetomenu',
        parent: 'distance',
        next: null,
        topLevel: false,
        shadow: true,
        inputs: {},
        fields: {DISTANCETOMENU: {name: 'DISTANCETOMENU', value: destination}}});
};

for (const enabled of [false, true]) {
    test(`distance falls back for either unprojectable endpoint with compiler=${enabled}`, t => {
        const vm = new VM();
        t.teardown(() => vm.quit());
        vm.setCompilerOptions({enabled});
        const add = (name, stage = false) => {
            const sprite = new Sprite(null, vm.runtime);
            sprite.name = name;
            sprite.costumes = [{name: 'costume', skinId: 0}];
            const target = sprite.createClone();
            target.isStage = stage;
            vm.runtime.addTarget(target);
            return target;
        };
        add('Stage', true);
        const warped = add('A//Sprite');
        const marker = add('Marker');
        marker.setXY(3, 4);
        vm.setSpriteFolderContainer('A', true);
        vm.setSpriteContainerGeometry('A', {frame: {x: 0, y: 0, width: 100, height: 60},
            perspective: [[20, 0], [-20, 0], [0, 0], [0, 0]]});
        warped.setXY(0, -150);
        t.notOk(warped.getWorldPosition().every(Number.isFinite), 'sprite is beyond the projection horizon');
        distanceScript(warped, '_mouse_');
        distanceScript(marker, warped.getName());

        const read = source => {
            const thread = vm.runtime._pushThread('set', source, {stackClick: true});
            vm.runtime._step();
            t.equal(thread.isCompiled, enabled);
            return source.variables.d.value;
        };
        t.equal(read(warped), 10000, 'source is unprojectable');
        t.equal(read(marker), 10000, 'destination is unprojectable');
        vm.setSpriteContainerGeometry('A', {perspective: null});
        warped.setXY(0, 0);
        t.equal(read(warped), 0, 'distance to the pointer recovers');
        t.equal(read(marker), 5, 'distance to another sprite recovers');
        t.same(vm.runtime.logger.getEntries(), [], 'reporters do not log warnings');
        t.end();
    });
}
