const StageLayering = require('./stage-layering');
const uid = require('../util/uid');
const Transform = require('../util/container-transform');
const Effects = require('../util/container-effects');
const ContainerOption = require('../util/container-option');
const TargetReferences = require('./target-references');
const Cast = require('../util/cast');
const Geometry = require('../util/graphic-geometry');
const logCloneLimit = require('../util/log-clone-limit');

const ancestors = name => {
    const parts = String(name).split('//');
    if (parts.length < 2 || parts.slice(0, -1).some(part => !part || part.endsWith('/'))) return [];
    return parts.slice(0, -1).map((part, index) => parts.slice(0, index + 1).join('//'));
};
const within = (path, parent) => path === parent || path.startsWith(`${parent}//`);

/** Project-owned container metadata. Folder membership continues to use sprite names. */
class SpriteContainers {
    constructor (runtime) {
        this.runtime = runtime;
        this.definitions = new Map();
        // Runtime-only container instances. Their IDs never enter project metadata.
        this.cloneDefinitions = new Map();
        this.cloneReferences = new Map();
        this.nextCloneId = 1;
        this._matrixCache = new WeakMap();
        // Built on structural changes. Each list includes descendants in target order
        // so a moving container can update exactly its members, including pen trails.
        this._members = new Map();
        this._syncedTargets = null;
        this._syncedRenderer = null;
        this.depth = 0;
        this.syncing = false;
        this.active = false;
    }

    get (path) {
        const value = this.definitions.get(path) || this.cloneDefinitions.get(path);
        return value ? {path,
            visible: value.visible,
            ...(value.effects ? {effects: {...value.effects}} : {}),
            ...(value.clip ? {clip: {...value.clip}} : {}),
            ...(value.stretch ? {stretch: {...value.stretch}} : {}),
            ...(value.geometry ? {geometry: Geometry.container(value.geometry)} : {}),
            ...(value.transform ? {transform: {...value.transform}} : {})} : null;
    }

    _clearMembers () {
        this._members.clear();
        this._syncedTargets = null;
        this._syncedRenderer = null;
    }

    _hasOriginal (path) {
        if (!this.definitions.has(path)) return false;
        if (!this.depth && this._syncedTargets === this.runtime.targets) {
            return Boolean(this._members.get(path)?.hasOriginal);
        }
        return this.runtime.targets.some(target => target.isOriginal &&
            !target.isStage && ancestors(target.getName()).includes(path));
    }

    // Public inputs are resolved here; internal renderer keys never become public references.
    resolveReference (value, target) {
        value = Cast.toString(value);
        if (value === ContainerOption.SELF) {
            const current = this.getContainingContainer(target);
            return current ? this.resolveReference(current.publicId) : null;
        }
        if (value.startsWith(ContainerOption.CLONE_PREFIX)) {
            const id = this.cloneReferences.get(value);
            const instance = this.cloneDefinitions.get(id);
            return instance && instance.active ? id : null;
        }
        if (value.startsWith(ContainerOption.ORIGINAL_PREFIX)) {
            const path = value.slice(ContainerOption.ORIGINAL_PREFIX.length);
            return this._hasOriginal(path) ? path : null;
        }
        if (TargetReferences.isReference(value)) return null;
        return this._hasOriginal(value) ? value : null;
    }

    getPublicId (id) {
        const instance = this.cloneDefinitions.get(id);
        return instance ? instance.publicId : this.definitions.has(id) ? ContainerOption.ORIGINAL_PREFIX + id : '';
    }

    getOriginalId (id) {
        const instance = this.cloneDefinitions.get(id);
        const path = instance ? instance.path : id;
        return this._hasOriginal(path) ? ContainerOption.ORIGINAL_PREFIX + path : '';
    }

    getAncestry (id) {
        if (this.definitions.has(id)) {
            return ancestors(`${id}//_`).filter(path => this.definitions.has(path));
        }
        if (this.cloneDefinitions.has(id)) {
            const member = this.runtime.targets.find(target =>
                target._containerClonePaths && target._containerClonePaths.includes(id));
            if (member) {
                const chain = this.getTargetContainers(member).map(container => container.id);
                return chain.slice(0, chain.indexOf(id) + 1);
            }
        }
        return [];
    }

    getParentId (id) {
        const chain = this.getAncestry(id);
        return chain.length > 1 ? this.getPublicId(chain[chain.length - 2]) : '';
    }

    _reserveCloneReference (requestedId = '', onFailure = () => {}) {
        const suffix = Cast.toString(requestedId);
        if (suffix.trim() !== suffix || /^\d+$/.test(suffix) || TargetReferences.isReference(suffix)) {
            onFailure('INVALID_CLONE_ID');
            return null;
        }
        const reference = ContainerOption.CLONE_PREFIX + (suffix || this.nextCloneId++);
        if (this.cloneReferences.has(reference)) {
            onFailure('CLONE_ID_IN_USE');
            return null;
        }
        this.cloneReferences.set(reference, null);
        return reference;
    }

    // Imported targets can be inspected before the VM installs them.
    serialize (targets = this.runtime.targets) {
        if (!this.definitions.size) return [];
        // During load and structural edits the membership index may not be ready yet.
        if (this.depth || targets !== this._syncedTargets) {
            const folders = new Set();
            for (const target of targets) {
                if (target.isOriginal && !target.isStage) {
                    ancestors(target.getName()).forEach(path => folders.add(path));
                }
            }
            return Array.from(this.definitions.keys()).filter(path => folders.has(path))
                .map(path => this.get(path));
        }
        return Array.from(this.definitions.keys()).filter(path => this._hasOriginal(path))
            .map(path => this.get(path));
    }

    load (data) {
        this._clearMembers();
        this.definitions.clear();
        this.cloneDefinitions.clear();
        this.cloneReferences.clear();
        this.nextCloneId = 1;
        this.runtime.lastContainerCloneId = '';
        if (Array.isArray(data)) {
            for (const entry of data) {
                if (!entry || typeof entry.path !== 'string' || !entry.path ||
                    !ancestors(`${entry.path}//_`).includes(entry.path)) continue;
                this.definitions.set(entry.path, {visible: entry.visible !== false,
                    effects: Effects.normalize(entry.effects),
                    stretch: entry.stretch ? Geometry.stretch(entry.stretch) : null,
                    geometry: Geometry.container(entry.geometry),
                    clip: Effects.copyClip(entry.clip),
                    transform: Transform.normalize(entry.transform)});
            }
        }
        this.runtime.requestContainersUpdate();
    }

    set (path, enabled) {
        if (enabled && TargetReferences.isReference(path)) return false;
        if (!this.runtime.targets.some(target => target.isOriginal && !target.isStage &&
            ancestors(target.getName()).includes(path))) return false;
        if (enabled) {
            const renderer = this.runtime.renderer;
            if (renderer && !renderer.setDrawableContainerPaths) {
                throw new Error('Containers require a renderer with container ordering support');
            }
            if (!this.definitions.has(path)) this.definitions.set(path, {visible: true});
        } else this.definitions.delete(path);
        this._refreshCloneAncestors();
        this.sync();
        return true;
    }

    setVisible (path, visible) {
        const container = this.definitions.get(path) || this.cloneDefinitions.get(path);
        if (!container) return false;
        container.visible = Boolean(visible);
        this.sync(null, path, true);
        return true;
    }

    setTransform (path, patch) {
        const container = this.definitions.get(path) || this.cloneDefinitions.get(path);
        if (!container || !patch || typeof patch !== 'object' ||
            Object.keys(patch).some(key => !Object.prototype.hasOwnProperty.call(Transform.defaults, key) ||
                !Transform.valid(key, patch[key]))) return false;
        const transform = Transform.normalize({...Transform.defaults, ...container.transform, ...patch});
        if (transform && this.runtime.renderer && !this.runtime.renderer.updateDrawableParentTransform) {
            throw new Error('Container transforms require a renderer with parent transform support');
        }
        container.transform = transform;
        this.sync(null, path);
        return true;
    }

    setStretch (path, value) {
        const container = this.definitions.get(path) || this.cloneDefinitions.get(path);
        if (!container || !value || ![value.x, value.y].every(Number.isFinite)) return false;
        container.stretch = Geometry.stretch(value);
        this.sync(null, path);
        return true;
    }

    getGeometryFrame (path) {
        const c = this.definitions.get(path) || this.cloneDefinitions.get(path);
        if (!c) return null;
        if (c.geometry) return {...c.geometry.frame};
        const renderer = this.runtime.renderer;
        return renderer && renderer.getContainerGeometryFrame ? renderer.getContainerGeometryFrame(path) :
            {x: 0, y: 0, width: 100, height: 100};
    }

    setGeometry (path, patch) {
        const container = this.definitions.get(path) || this.cloneDefinitions.get(path);
        if (!container || !patch || typeof patch !== 'object' ||
            Object.keys(patch).some(k => !['frame', 'borders', 'nineSlice', 'perspective'].includes(k))) return false;
        for (const [key, normalize] of [['perspective', Geometry.perspective], ['borders', Geometry.margins],
            ['nineSlice', Geometry.dimensions]]) {
            if (Object.prototype.hasOwnProperty.call(patch, key) && patch[key] !== null && !normalize(patch[key])) {
                return false;
            }
        }
        // Clearing an absent effect must not capture a reference frame before geometry is configured.
        if (!container.geometry && !Object.prototype.hasOwnProperty.call(patch, 'frame') &&
            Object.values(patch).every(value => value === null)) return true;
        const normalized = Geometry.container({frame: this.getGeometryFrame(path), ...container.geometry, ...patch});
        if (!normalized) return false;
        if (this.runtime.renderer && !this.runtime.renderer.getContainerGeometryFrame) {
            throw new Error('Container geometry requires an updated Blockdia renderer');
        }
        container.geometry = normalized;
        this.sync(null, path);
        return true;
    }

    setEffects (path, patch) {
        const container = this.definitions.get(path) || this.cloneDefinitions.get(path);
        if (!container || (patch !== null && (!patch || typeof patch !== 'object' ||
            Object.keys(patch).some(key => !Effects.names.includes(key) || !Number.isFinite(patch[key]))))) {
            return false;
        }
        this._requireAppearanceRenderer();
        container.effects = patch === null ? null : Effects.normalize({...container.effects, ...patch});
        this._updateAppearance(path, container);
        return true;
    }

    setClip (path, clip) {
        const container = this.definitions.get(path) || this.cloneDefinitions.get(path);
        if (!container || (clip !== null && !Effects.validClip(clip))) return false;
        this._requireAppearanceRenderer();
        container.clip = Effects.copyClip(clip);
        this._updateAppearance(path, container);
        return true;
    }

    _requireAppearanceRenderer () {
        const renderer = this.runtime.renderer;
        if (renderer && !renderer.updateDrawableContainerAppearance) {
            throw new Error('Container effects require a renderer with container compositing support');
        }
    }

    _updateAppearance (path, container) {
        const renderer = this.runtime.renderer;
        if (renderer) renderer.updateDrawableContainerAppearance(path, container.effects, container.clip);
        this.runtime.requestRedraw();
        this.runtime.requestContainersUpdate();
    }

    setOrder (path, order, relative = false) {
        if (!this.definitions.has(path) && !this.cloneDefinitions.has(path)) return false;
        const renderer = this.runtime.renderer;
        if (renderer) {
            renderer.setDrawableContainerOrder(path, order, StageLayering.SPRITE_LAYER, relative);
            this.refreshExecutableOrder();
            this.runtime.requestRedraw();
        }
        this.runtime.requestContainersUpdate();
        return true;
    }

    // Scratch uses layer order for execution order too. A constrained layer
    // request must not move a child past its container in the execution list.
    refreshExecutableOrder () {
        const renderer = this.runtime.renderer;
        if ((!this.definitions.size && !this.cloneDefinitions.size) || !renderer) return;
        this.runtime.executableTargets.sort((a, b) =>
            renderer.getDrawableOrder(a.drawableID) - renderer.getDrawableOrder(b.drawableID));
    }

    beginUpdate () {
        this.depth++;
    }

    endUpdate () {
        this.depth = Math.max(0, this.depth - 1);
        if (!this.depth) this.sync();
    }

    getContainingContainer (target) {
        const containers = target ? this.getTargetContainers(target) : [];
        return containers.length ? containers[containers.length - 1] : null;
    }

    // A named frame always means the original container. The relative frame follows
    // the executing target's actual instance ancestry, or the stage outside containers.
    getCoordinateMatrix (path, target) {
        let chain;
        if (path === ContainerOption.SELF) {
            chain = target ? this._getTargetContainers(target) : [];
        } else {
            const id = this.resolveReference(path);
            if (id === null) return null;
            chain = this.getAncestry(id).map(key => this.definitions.get(key) || this.cloneDefinitions.get(key));
        }
        return chain.reduce((parent, container) =>
            Transform.multiply(parent, this._localMatrix(container)),
        Transform.identity);
    }

    localToWorld (path, x, y, target) {
        return this._convertPoint(path, x, y, target, Transform.point);
    }

    getSpaceMatrix (space, target) {
        return space === ContainerOption.STAGE ? Transform.identity : this.getCoordinateMatrix(space, target);
    }

    convertPoint (from, to, x, y, target) {
        if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
        const source = this.getSpaceMatrix(from, target);
        const destination = this.getSpaceMatrix(to, target);
        if (!source || !destination) return null;
        const world = Transform.point(source, x, y);
        const result = Transform.inversePoint(destination, world[0], world[1]);
        return result.every(Number.isFinite) ? result : null;
    }

    worldToLocal (path, x, y, target) {
        return this._convertPoint(path, x, y, target, Transform.inversePoint);
    }

    _convertPoint (path, x, y, target, convert) {
        if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
        const matrix = this.getCoordinateMatrix(path, target);
        if (!matrix) return null;
        const result = convert(matrix, x, y);
        return result.every(Number.isFinite) ? result : null;
    }

    // Geometry, stretch and transform are replaced by setters, never mutated in place.
    _localMatrix (container) {
        const definition = container.id ? this.definitions.get(container.id) ||
            this.cloneDefinitions.get(container.id) : container;
        const previous = this._matrixCache.get(definition);
        const {transform, stretch, geometry} = definition;
        if (previous && previous.transform === transform && previous.stretch === stretch &&
            previous.geometry === geometry) return previous.matrix;
        const matrix = Transform.matrix(transform, stretch, geometry);
        this._matrixCache.set(definition, {transform, stretch, geometry, matrix});
        return matrix;
    }

    // Public snapshots stay independent; synchronization uses the immutable internal values.
    getTargetContainers (target) {
        return this._getTargetContainers(target).map(container => ({...container,
            ...(container.effects ? {effects: {...container.effects}} : {}),
            ...(container.clip ? {clip: {...container.clip}} : {}),
            ...(container.stretch ? {stretch: {...container.stretch}} : {}),
            ...(container.geometry ? {geometry: Geometry.container(container.geometry)} : {}),
            ...(container.transform ? {transform: {...container.transform}} : {})}));
    }

    // The same membership drives rendering, visibility and the editor's layer tree.
    _getTargetContainers (target) {
        if (target.isStage) return [];
        return (target._containerClonePaths || ancestors(target.getName())).map(id => {
            const instance = this.cloneDefinitions.get(id);
            const definition = instance || this.definitions.get(id);
            return definition ? {id,
                publicId: this.getPublicId(id),
                path: instance ? instance.path : id,
                visible: definition.visible,
                ...(definition.effects ? {effects: definition.effects} : {}),
                ...(definition.clip ? {clip: definition.clip} : {}),
                ...(definition.stretch ? {stretch: definition.stretch} : {}),
                ...(definition.geometry ? {geometry: definition.geometry} : {}),
                ...(definition.transform ? {transform: definition.transform} : {}),
                isClone: Boolean(instance)} : null;
        }).filter(Boolean);
    }

    /** Snapshot every live member of the selected container, including existing clones and nested instances. */
    createClone (path, options = {}) {
        const runtime = this.runtime;
        runtime.lastCloneId = '';
        runtime.lastContainerCloneId = '';
        if (!this.definitions.has(path) && !this.cloneDefinitions.has(path)) return [];
        const sources = runtime.targets.filter(target => !target.isStage &&
            this.getTargetContainers(target).some(container => container.id === path));
        if (!sources.length) return [];
        const logContext = {...options.logContext,
            source: 'containers',
            subjectName: this.cloneDefinitions.get(path)?.path || path};
        if (!runtime.clonesAvailable(sources.length)) {
            logCloneLimit(runtime, logContext.subjectName, logContext);
            if (options.onFailure) options.onFailure('CLONE_LIMIT');
            return [];
        }
        const renderer = runtime.renderer;
        if (renderer) sources.sort((a, b) => a.getLayerOrder() - b.getLayerOrder());
        const rootReference = this._reserveCloneReference(options.cloneId, options.onFailure);
        if (!rootReference) return [];
        const references = [rootReference];
        const instances = new Map();
        const clones = [];
        const rollback = () => {
            clones.forEach(target => runtime.disposeTarget(target));
            instances.forEach(id => this.cloneDefinitions.delete(id));
            references.forEach(reference => this.cloneReferences.delete(reference));
            runtime.lastCloneId = '';
            runtime.lastContainerCloneId = '';
        };
        try {
            this.beginUpdate();
            try {
                for (const source of sources) {
                    const membership = this.getTargetContainers(source);
                    const root = membership.findIndex(container => container.id === path);
                    const paths = membership.map((container, index) => {
                        if (index < root) return container.id;
                        if (!instances.has(container.id)) {
                            const id = `_container_clone_:${uid()}`;
                            const publicId = container.id === path ? rootReference : this._reserveCloneReference();
                            if (container.id !== path) references.push(publicId);
                            instances.set(container.id, id);
                            this.cloneReferences.set(publicId, id);
                            this.cloneDefinitions.set(id, {path: container.path,
                                publicId,
                                active: false,
                                visible: container.visible,
                                effects: container.effects ? {...container.effects} : null,
                                clip: container.clip ? {...container.clip} : null,
                                stretch: container.stretch ? {...container.stretch} : null,
                                geometry: Geometry.container(container.geometry),
                                transform: container.transform ? {...container.transform} : null});
                        }
                        return instances.get(container.id);
                    });
                    const clone = source.makeClone({containerPaths: paths,
                        startHats: false,
                        logContext,
                        onFailure: options.onFailure});
                    if (!clone) {
                        rollback();
                        return [];
                    }
                    clones.push(clone);
                    runtime.addTarget(clone);
                }
            } finally {
                this.endUpdate();
            }
            // New instances are siblings of the source container, immediately behind it.
            if (renderer) {
                const order = sources.reduce((minimum, target) => Math.min(minimum, target.getLayerOrder()), Infinity);
                this.setOrder(instances.get(path), order === 0 ? -Infinity : order);
            }
            // Publish the complete subtree and its root result before any clone-start script runs.
            instances.forEach(id => {
                this.cloneDefinitions.get(id).active = true;
            });
            runtime.lastContainerCloneId = rootReference;
        } catch (error) {
            this.beginUpdate();
            try {
                rollback();
            } finally {
                this.endUpdate();
            }
            throw error;
        }
        if (options.startHats !== false) {
            clones.forEach(target => runtime.startHats('control_start_as_clone', null, target));
        }
        return clones;
    }

    // Only runtime instances can be deleted by scripts; source sprites remain project assets.
    deleteClone (path) {
        if (!this.cloneDefinitions.has(path)) return;
        const members = this.runtime.targets.filter(target => !target.isOriginal && !target.isStage &&
            this.getTargetContainers(target).some(container => container.id === path));
        this.beginUpdate();
        try {
            for (const target of members) {
                // RenderedTarget.dispose also stops all scripts belonging to this member.
                this.runtime.disposeTarget(target);
            }
        } finally {
            this.endUpdate();
        }
    }

    // Rename/reparent an entire folder atomically with its sprite-name changes.
    // Dissolving drops that container but preserves nested container definitions.
    move (source, destination, dissolve = false) {
        const next = new Map();
        const renamedPaths = new Map();
        for (const [path, value] of this.definitions) {
            if (!within(path, source)) next.set(path, value);
        }
        for (const [path, value] of this.definitions) {
            if (!within(path, source) || (dissolve && path === source)) continue;
            const suffix = path.slice(source.length);
            const renamed = destination ? destination + suffix : suffix.slice(2);
            if (renamed) {
                // Reject a collision before publishing any paths or rewriting menu references.
                // Empty folders no longer exist in the project, even if a stale definition remains.
                if (next.has(renamed) && this._hasOriginal(renamed)) return false;
                next.set(renamed, value);
                renamedPaths.set(path, renamed);
            }
        }
        this.definitions = next;
        this._clearMembers();
        const blocks = new Set(this.runtime.targets.map(target => target.blocks));
        for (const blockContainer of blocks) {
            blockContainer.updateContainerReferences(renamedPaths);
        }
        for (const value of this.cloneDefinitions.values()) {
            if (within(value.path, source) && !(dissolve && value.path === source)) {
                const suffix = value.path.slice(source.length);
                value.path = destination ? destination + suffix : suffix.slice(2);
            }
        }
        this._refreshCloneAncestors();
        return true;
    }

    // Converting a folder or moving one can add or remove external parents.
    // Keep the cloned subtree itself independent of the current source definition.
    _refreshCloneAncestors () {
        if (!this.cloneDefinitions.size) return;
        for (const target of this.runtime.targets) {
            const paths = target._containerClonePaths;
            if (!paths) continue;
            const rootIndex = paths.findIndex(path => this.cloneDefinitions.has(path));
            if (rootIndex < 0) continue;
            const root = this.cloneDefinitions.get(paths[rootIndex]);
            target._containerClonePaths = ancestors(root.path).filter(path => this.definitions.has(path))
                .concat(paths.slice(rootIndex));
        }
    }

    _appearance (id) {
        const {matrix} = this._members.get(id);
        const {effects, clip, geometry} = this.definitions.get(id) || this.cloneDefinitions.get(id);
        return {id, matrix, effects, clip, geometry: geometry || null};
    }

    // Compute a world matrix once per affected container. Ancestors outside
    // the changed subtree keep their cached matrix, even for nested instances.
    _syncMatrix (target, definitions, changedPath, updated) {
        let matrix = Transform.identity;
        let affected = !changedPath;
        for (const container of definitions) {
            const id = container.id;
            let entry = this._members.get(id);
            if (!entry) {
                entry = {targets: [], matrix: null, hasOriginal: false};
                this._members.set(id, entry);
            }
            if (!changedPath) {
                entry.targets.push(target);
                if (target.isOriginal) entry.hasOriginal = true;
            }
            if (id === changedPath) affected = true;
            if (affected && !updated.has(id)) {
                entry.matrix = Transform.multiply(matrix, this._localMatrix(container));
                updated.add(id);
            }
            matrix = entry.matrix;
        }
        return matrix;
    }

    sync (extraTarget, changedPath = null, visibilityOnly = false) {
        if (this.depth || this.syncing ||
            (!this.definitions.size && !this.cloneDefinitions.size && !this.active)) return;
        this.active = this.definitions.size > 0 || this.cloneDefinitions.size > 0;
        this.syncing = true;
        try {
            const renderer = this.runtime.renderer;
            // reorderTarget replaces the list, changing the order of overlapping pen strokes.
            const partial = this._syncedTargets === this.runtime.targets && this._syncedRenderer === renderer &&
                this._members.has(changedPath);
            const targets = partial ? this._members.get(changedPath).targets : this.runtime.targets.slice();
            if (!partial) this._clearMembers();
            const pendingTarget = extraTarget && !targets.includes(extraTarget);
            if (pendingTarget) targets.push(extraTarget);
            const memberships = [];
            const changedTargets = [];
            const updated = new Set();
            for (const target of targets) {
                if (target.isStage) continue;
                const definitions = this._getTargetContainers(target);
                const visible = definitions.every(container => container.visible);
                if (target._containerVisible !== visible) {
                    target._containerVisible = visible;
                    target.updateContainerVisibility();
                }
                if (partial && visibilityOnly) continue;
                const drawables = target.getDrawableIDs();
                const matrix = this._syncMatrix(target, definitions, partial ? changedPath : null, updated);
                const geometries = definitions.map(c => [c.id, c.geometry]);
                const previousGeometry = target._containerGeometries;
                const changed = !target._containerTransform || !previousGeometry ||
                    geometries.length !== previousGeometry.length ||
                    geometries.some((entry, i) => entry[0] !== previousGeometry[i][0] ||
                        entry[1] !== previousGeometry[i][1]) ||
                    matrix.some((n, i) => n !== target._containerTransform[i]);
                target._containerGeometries = geometries;
                // The first synchronization initializes new targets (including pen-down clones).
                const previousPosition = changed && target._containerTransform && target.onTargetMoved ?
                    target.getWorldPosition() : null;
                target._containerTransform = matrix;
                if (renderer && (!partial || changed)) {
                    drawables.forEach(id => renderer.updateDrawableParentTransform(id, matrix));
                }
                if (previousPosition) {
                    const position = target.getWorldPosition();
                    if (position[0] !== previousPosition[0] || position[1] !== previousPosition[1]) {
                        // Local coordinates did not change, so pen trails need the old world position.
                        target.onTargetMoved(target, target.x, target.y, false, previousPosition);
                    }
                }
                // Publish visual changes only after renderer geometry and memberships are synchronized.
                if (changed) changedTargets.push(target);
                if (partial) continue;
                const bubble = target.getCustomState('Scratch.looks');
                if (bubble && bubble.drawableId !== null) drawables.push(bubble.drawableId);
                memberships.push({containers: definitions.map(c => c.id), drawables});
            }
            if (!partial) {
                for (const id of this.cloneDefinitions.keys()) {
                    if (!this._members.has(id)) {
                        this.cloneReferences.delete(this.cloneDefinitions.get(id).publicId);
                        this.cloneDefinitions.delete(id);
                    }
                }
            }
            if (renderer && !(partial && visibilityOnly)) {
                if (partial && renderer.updateDrawableContainerAppearances) {
                    renderer.updateDrawableContainerAppearances(Array.from(updated, id => this._appearance(id)));
                } else {
                    const states = Array.from(this._members.keys(), id => this._appearance(id));
                    renderer.setDrawableContainerAppearances(states);
                }
                if (!partial) {
                    renderer.setDrawableContainerPaths(StageLayering.SPRITE_LAYER, memberships);
                    this.refreshExecutableOrder();
                }
            }
            // initDrawable runs before addTarget. Do not retain a provisional member.
            if (pendingTarget) {
                this._clearMembers();
            } else if (this.active) {
                this._syncedTargets = this.runtime.targets;
                this._syncedRenderer = renderer;
            }
            changedTargets.forEach(target => target.emitVisualChange());
            this.runtime.requestRedraw();
            this.runtime.requestContainersUpdate();
        } catch (error) {
            // A failed renderer call can leave both memberships and matrices incomplete.
            this._clearMembers();
            throw error;
        } finally {
            this.syncing = false;
        }
    }
}

module.exports = SpriteContainers;
