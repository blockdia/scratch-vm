const test = require('tap').test;
const VM = require('../../src/virtual-machine');
const Sprite = require('../../src/sprites/sprite');

test('a container path conflict rejects the entire move before rewriting references', t => {
    const vm = new VM();
    t.teardown(() => vm.quit());
    const containers = vm.runtime.spriteContainers;
    const add = path => {
        const sprite = new Sprite(null, vm.runtime);
        sprite.name = `${path}//member`;
        const target = sprite.createClone();
        vm.runtime.addTarget(target);
        containers.set(path, true);
        return target;
    };
    add('A//C');
    const member = add('A//B');
    const existing = add('B');
    containers.setVisible('B', false);
    const menu = {name: 'containers', value: 'A//B'};
    member.blocks.createBlock({
        id: 'ref',
        opcode: 'containers_menu_containers',
        fields: {containers: menu},
        inputs: {},
        parent: null,
        next: null,
        shadow: true,
        topLevel: false
    });

    const before = containers.serialize();
    t.equal(containers.move('A', '', true), false);
    t.same(containers.serialize(), before);
    t.notOk(containers.get('C'), 'even non-conflicting siblings remain unchanged');
    t.equal(menu.value, 'A//B');
    vm.renameSprite(existing.id, 'outside');
    t.equal(containers.move('A', '', true), true, 'a vacated destination can be reused');
    t.ok(containers.get('B').visible, 'the promoted container keeps its own visibility');
    t.equal(menu.value, 'B');
    t.end();
});
