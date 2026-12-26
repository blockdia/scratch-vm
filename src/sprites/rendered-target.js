const GraphicGeometry = require('../util/graphic-geometry');
const MathUtil = require('../util/math-util');
const StringUtil = require('../util/string-util');
const Cast = require('../util/cast');
const Clone = require('../util/clone');
const logCloneLimit = require('../util/log-clone-limit');
const Target = require('../engine/target');
const StageLayering = require('../engine/stage-layering');
const ComponentModel = require('../components/model');
const ComponentController = require('../components/controller');
const ContainerTransform = require('../util/container-transform');

/**
 * Rendered target: instance of a sprite (clone), or the stage.
 */
class RenderedTarget extends Target {
    /**
     * @param {!Sprite} sprite Reference to the parent sprite.
     * @param {Runtime} runtime Reference to the runtime.
     * @constructor
     */
    constructor (sprite, runtime) {
        super(runtime, sprite.blocks);

        /**
         * Reference to the sprite that this is a render of.
         * @type {!Sprite}
         */
        this.sprite = sprite;
        /**
         * Reference to the global renderer for this VM, if one exists.
         * @type {?RenderWebGL}
         */
        this.renderer = null;
        if (this.runtime) {
            this.renderer = this.runtime.renderer;
        }
        /**
         * ID of the drawable for this rendered target,
         * returned by the renderer, if rendered.
         * @type {?Number}
         */
        this.drawableID = null;
        this.component = null;
        this.componentController = null;
        this.componentError = null;

        /**
         * Drag state of this rendered target. If true, x/y position can't be
         * changed by blocks.
         * @type {boolean}
         */
        this.dragging = false;

        /**
         * Map of current graphic effect values.
         * @type {!Object.<string, number>}
         */
        this.effects = {
            color: 0,
            fisheye: 0,
            whirl: 0,
            pixelate: 0,
            mosaic: 0,
            brightness: 0,
            ghost: 0
        };

        /**
         * Whether this represents an "original" non-clone rendered-target for a sprite,
         * i.e., created by the editor and not clone blocks.
         * @type {boolean}
         */
        this.isOriginal = true;
        // Public instance reference, separate from the internal Target.id.
        this.publicId = '';

        /**
         * Whether this rendered target represents the Scratch stage.
         * @type {boolean}
         */
        this.isStage = false;

        /**
         * Scratch X coordinate. Currently should range from -240 to 240.
         * @type {Number}
         */
        this.x = 0;

        /**
         * Scratch Y coordinate. Currently should range from -180 to 180.
         * @type {number}
         */
        this.y = 0;

        /**
         * Scratch direction. Currently should range from -179 to 180.
         * @type {number}
         */
        this.direction = 90;

        /**
         * Whether the rendered target is draggable on the stage
         * @type {boolean}
         */
        this.draggable = false;

        /**
         * Whether the rendered target is currently visible.
         * @type {boolean}
         */
        this.visible = true;
        this._containerVisible = true;
        this._containerClonePaths = null;

        /**
         * Size of rendered target as a percent of costume size.
         * @type {number}
         */
        this.size = 100;
        this.stretch = {x: 100, y: 100};
        this.nineSlice = null;
        this.clipShape = null;
        this.perspective = null;
        this.costumeMask = null;

        /**
         * Currently selected costume index.
         * @type {number}
         */
        this.currentCostume = 0;

        /**
         * Current rotation style.
         * @type {!string}
         */
        this.rotationStyle = RenderedTarget.ROTATION_STYLE_ALL_AROUND;

        /**
         * Loudness for sound playback for this target, as a percentage.
         * @type {number}
         */
        this.volume = 100;

        /**
         * Current tempo (used by the music extension).
         * This property is global to the project and stored in the stage.
         * @type {number}
         */
        this.tempo = 60;

        /**
         * The transparency of the video (used by extensions with camera input).
         * This property is global to the project and stored in the stage.
         * @type {number}
         */
        this.videoTransparency = 50;

        /**
         * The state of the video input (used by extensions with camera input).
         * This property is global to the project and stored in the stage.
         *
         * Defaults to ON. This setting does not turn the video by itself. A
         * video extension once loaded will set the video device to this
         * setting. Set to ON when a video extension is added in the editor the
         * video will start ON. If the extension is loaded as part of loading a
         * saved project the extension will see the value set when the stage
         * was loaded from the saved values including the video state.
         *
         * @type {string}
         */
        this.videoState = RenderedTarget.VIDEO_STATE.ON;

        /**
         * The language to use for speech synthesis, in the text2speech extension.
         * It is initialized to null so that on extension load, we can check for
         * this and try setting it using the editor locale.
         * @type {string}
         */
        this.textToSpeechLanguage = null;

        // Node-style event emitters have non-zero performance overhead compared to function calls, so we
        // replace some very high frequency events with these specific methods that are overridden elsewhere.
        this.onTargetMoved = null;
        this.onTargetVisualChange = null;

        this.interpolationData = null;
    }

    /**
     * Create a drawable with the this.renderer.
     * @param {boolean} layerGroup The layer group this drawable should be added to
     * @param {boolean} startHats Whether to start clone hats immediately.
     */
    initDrawable (layerGroup, startHats = true) {
        if (this.renderer) {
            if (this.componentController) this.componentController.init();
            else this.drawableID = this.renderer.createDrawable(layerGroup);
        }
        this.runtime.spriteContainers.sync(this);
        // If we're a clone, start the hats.
        if (!this.isOriginal && startHats) {
            this.runtime.startHats(
                'control_start_as_clone', null, this
            );
        }
    }

    setComponent (config) {
        if (this.isStage) throw new Error('The stage cannot be a component');
        const next = ComponentModel.normalize(config, this.getCostumes());
        if (this.renderer && (!this.renderer.createDrawableGroup || !this.renderer.destroyDrawableGroup)) {
            throw new Error('Components require a renderer with drawable group support');
        }
        const order = this.getLayerOrder();
        // Keep the existing drawable alive until the replacement group is usable.
        // A failed SB3 component must still be able to render as a plain sprite.
        const previous = {
            component: this.component,
            componentError: this.componentError,
            componentController: this.componentController,
            drawableID: this.drawableID
        };
        this.component = next;
        this.componentError = null;
        const controller = new ComponentController(this);
        this.componentController = controller;
        try {
            controller.sync();
            if (this.renderer && order !== null) {
                this.renderer.setDrawableGroupOrder(controller.group, order === 0 ? -Infinity : order);
            }
            this.runtime.spriteContainers.sync(this);
        } catch (error) {
            Object.assign(this, previous);
            controller.dispose();
            throw error;
        }
        if (previous.componentController) previous.componentController.dispose();
        else if (this.renderer && previous.drawableID !== null) {
            this.renderer.destroyDrawable(previous.drawableID, StageLayering.SPRITE_LAYER);
        }
        this.runtime.requestRedraw();
        this.runtime.requestTargetsUpdate(this);
    }

    getDrawableIDs (activeOnly = false) {
        return this.componentController ? this.componentController.ids(activeOnly) : [this.drawableID];
    }

    _componentBounds () {
        const bounds = this.getDrawableIDs(true).map(id => this.renderer.getBounds(id));
        return {
            left: Math.min(...bounds.map(b => b.left)),
            right: Math.max(...bounds.map(b => b.right)),
            bottom: Math.min(...bounds.map(b => b.bottom)),
            top: Math.max(...bounds.map(b => b.top))
        };
    }

    _componentFence (x, y) {
        const bounds = this._componentBounds();
        const current = this.localToWorld(this.x, this.y);
        const next = this.localToWorld(x, y);
        const inset = Math.min(15, Math.floor(Math.min(bounds.right - bounds.left, bounds.top - bounds.bottom) / 2));
        const sx = (this.runtime.stageWidth / 2) - inset;
        const sy = (this.runtime.stageHeight / 2) - inset;
        const local = this.worldToLocal(
            MathUtil.clamp(next[0], current[0] - sx - bounds.right, current[0] + sx - bounds.left),
            MathUtil.clamp(next[1], current[1] - sy - bounds.top, current[1] + sy - bounds.bottom));
        return local.every(Number.isFinite) ? local : [x, y];
    }

    localToWorld (x, y) {
        return ContainerTransform.point(this._containerTransform || ContainerTransform.identity, x, y);
    }

    worldToLocal (x, y) {
        return ContainerTransform.inversePoint(this._containerTransform || ContainerTransform.identity, x, y);
    }

    getWorldPosition () {
        return this.localToWorld(this.x, this.y);
    }

    setWorldPosition (x, y) {
        if (this.isStage) return;
        if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
        const position = this.worldToLocal(x, y);
        if (!position.every(Number.isFinite)) return false;
        this.setXY(...position);
        return true;
    }

    // Transform the movement heading, independently of this sprite's costume rotation style.
    getWorldDirection () {
        const matrix = this._containerTransform || ContainerTransform.identity;
        if (matrix.steps) return ContainerTransform.directionAt(matrix, this.x, this.y, this.direction);
        const angle = (90 - this.direction) * Math.PI / 180;
        const x = Math.cos(angle);
        const y = Math.sin(angle);
        const worldAngle = Math.atan2((matrix[1] * x) + (matrix[3] * y), (matrix[0] * x) + (matrix[2] * y));
        return MathUtil.wrapClamp(90 - (worldAngle * 180 / Math.PI), -179, 180);
    }

    getWorldSize () {
        const matrix = this._containerTransform || ContainerTransform.identity;
        return this.size * (matrix.sizeScale || 1);
    }

    // Nonlinear warps also need the position at which to invert the heading.
    setWorldDirection (direction) {
        if (this.isStage) return;
        if (!Number.isFinite(direction)) return false;
        const matrix = this._containerTransform || ContainerTransform.identity;
        const local = ContainerTransform.inverseDirection(matrix, MathUtil.wrapClamp(direction, -179, 180),
            ...(matrix.steps ? this.getWorldPosition() : []));
        if (!Number.isFinite(local)) return false;
        this.setDirection(local);
        return true;
    }

    setWorldSize (size) {
        if (!Number.isFinite(size)) return;
        const matrix = this._containerTransform || ContainerTransform.identity;
        this.setSize(size / (matrix.sizeScale || 1));
    }

    get audioPlayer () {
        /* eslint-disable no-console */
        console.warn('get audioPlayer deprecated, please update to use .sprite.soundBank methods');
        console.warn(new Error('stack for debug').stack);
        /* eslint-enable no-console */
        const bank = this.sprite.soundBank;
        const audioPlayerProxy = {
            playSound: soundId => bank.play(this, soundId)
        };

        Object.defineProperty(this, 'audioPlayer', {
            configurable: false,
            enumerable: true,
            writable: false,
            value: audioPlayerProxy
        });

        return audioPlayerProxy;
    }

    /**
     * Initialize the audio player for this sprite or clone.
     */
    initAudio () {
    }

    /**
     * Rotation style for "all around"/spinning.
     * @type {string}
     */
    static get ROTATION_STYLE_ALL_AROUND () {
        return 'all around';
    }

    /**
     * Rotation style for "left-right"/flipping.
     * @type {string}
     */
    static get ROTATION_STYLE_LEFT_RIGHT () {
        return 'left-right';
    }

    /**
     * Rotation style for "no rotation."
     * @type {string}
     */
    static get ROTATION_STYLE_NONE () {
        return "don't rotate";
    }

    /**
     * Available states for video input.
     * @enum {string}
     */
    static get VIDEO_STATE () {
        return {
            OFF: 'off',
            ON: 'on',
            ON_FLIPPED: 'on-flipped'
        };
    }

    emitVisualChange () {
        if (this.onTargetVisualChange) {
            this.onTargetVisualChange(this);
        }
    }

    /**
     * Set the X and Y coordinates.
     * @param {!number} x New X coordinate, in Scratch coordinates.
     * @param {!number} y New Y coordinate, in Scratch coordinates.
     * @param {?boolean} force Force setting X/Y, in case of dragging
     */
    setXY (x, y, force) { // used by compiler
        if (this.isStage || !Number.isFinite(x) || !Number.isFinite(y)) return;
        if (this.dragging && !force) return;
        const oldX = this.x;
        const oldY = this.y;
        if (this.renderer) {
            const position = this.runtime.runtimeOptions.fencing ?
                (this.componentController ? this._componentFence(x, y) :
                    this.renderer.getFencedPositionOfDrawable(this.drawableID, [x, y])) :
                [x, y];
            this.x = position[0];
            this.y = position[1];

            this.renderer.updateDrawablePosition(this.drawableID, position);
            if (this.componentController) this.componentController.sync();
            if (this.visible) {
                this.emitVisualChange();
                this.runtime.requestRedraw();
            }
        } else {
            this.x = x;
            this.y = y;
        }
        if (this.onTargetMoved) {
            this.onTargetMoved(this, oldX, oldY, force);
        }
        this.runtime.requestTargetsUpdate(this);
    }

    /**
     * Get the rendered direction and scale, after applying rotation style.
     * @return {object<string, number>} Direction and scale to render.
     */
    _getRenderedDirectionAndScale () {
        // Default: no changes to `this.direction` or `this.scale`.
        let finalDirection = this.direction;
        let finalScale = [this.size, this.size];
        if (this.rotationStyle === RenderedTarget.ROTATION_STYLE_NONE) {
            // Force rendered direction to be 90.
            finalDirection = 90;
        } else if (this.rotationStyle === RenderedTarget.ROTATION_STYLE_LEFT_RIGHT) {
            // Force rendered direction to be 90, and flip drawable if needed.
            finalDirection = 90;
            const scaleFlip = (this.direction < 0) ? -1 : 1;
            finalScale = [scaleFlip * this.size, this.size];
        }
        finalScale[0] *= this.stretch.x / 100;
        finalScale[1] *= this.stretch.y / 100;
        return {direction: finalDirection, scale: finalScale};
    }

    setStretch (value) {
        if (this.isStage || !value || !Number.isFinite(value.x) || !Number.isFinite(value.y)) return;
        this.stretch = GraphicGeometry.stretch(value);
        this.setDirection(this.direction);
    }

    setClipShape (value) {
        if (this.isStage || (value !== null && !GraphicGeometry.validClip(value))) return;
        this.clipShape = GraphicGeometry.copyClip(value);
        this.updateAllDrawableProperties();
    }

    setNineSliceSize (value) {
        if (this.isStage || (value !== null && !GraphicGeometry.dimensions(value))) return;
        this.nineSlice = GraphicGeometry.dimensions(value);
        this.updateAllDrawableProperties();
    }

    setPerspective (value) {
        const normalized = GraphicGeometry.perspective(value);
        if (this.isStage || (value !== null && !normalized)) return;
        this.perspective = normalized;
        this.updateAllDrawableProperties();
    }

    setCostumeMask (value) {
        const normalized = GraphicGeometry.costumeMask(value);
        if (this.isStage || (value !== null && (!normalized || this.getCostumeIndexByName(value.costume) < 0))) return;
        this.costumeMask = normalized;
        this.updateAllDrawableProperties();
    }

    getGraphicFrame () {
        if (this.componentController) return this.componentController.getFrame();
        const costume = this.getCostumes()[this.currentCostume];
        if (!this.renderer || !costume) return [-50, 50, -50, 50];
        const source = this.renderer.getSkinSize(costume.skinId);
        const center = this.renderer.getSkinRotationCenter(costume.skinId);
        const n = costume.nineSlice || {left: 0, right: 0, top: 0, bottom: 0};
        const size = this.nineSlice ? [Math.max(this.nineSlice.width, Math.min(source[0], n.left + n.right)),
            Math.max(this.nineSlice.height, Math.min(source[1], n.top + n.bottom))] : source;
        const cx = center[0] * size[0] / Math.max(source[0], 0.01);
        const cy = center[1] * size[1] / Math.max(source[1], 0.01);
        return [-cx, size[0] - cx, cy - size[1], cy];
    }

    setNineSliceMargins (value, partName = null) {
        const margins = GraphicGeometry.margins(value);
        if (this.isStage || !margins) return;
        if (this.componentController) {
            const parts = this.component.parts.filter(p =>
                (partName === null ? p.name !== 'thumb' : p.name === partName));
            if (!parts.length) return;
            for (const part of parts) {
                const costume = this.getCostumes()[this.getCostumeIndexByName(part.costume)];
                if (costume) costume.nineSlice = {...margins};
            }
        } else {
            const costume = this.getCostumes()[this.currentCostume];
            if (partName !== null || !costume) return;
            costume.nineSlice = margins;
        }
        // Costumes are shared by runtime clones; source borders follow the costume.
        for (const clone of this.sprite.clones) clone.updateAllDrawableProperties();
    }

    syncDrawableGeometry (id, costume, offset = [0, 0], slice = true, frame = null) {
        if (!this.renderer) return;
        const nine = slice && this.nineSlice ?
            {left: 0, right: 0, top: 0, bottom: 0, ...costume.nineSlice, ...this.nineSlice} : null;
        if (this.renderer.updateDrawableNineSlice) this.renderer.updateDrawableNineSlice(id, nine);
        else if (nine) throw new Error('Nine-slice requires an updated Blockdia renderer');
        if (this.renderer.updateDrawableClipShape) this.renderer.updateDrawableClipShape(id, this.clipShape, offset);
        else if (this.clipShape) throw new Error('Shape clipping requires an updated Blockdia renderer');
        if (this.renderer.updateDrawablePerspective) {
            this.renderer.updateDrawablePerspective(id, this.perspective ?
                {frame, corners: this.perspective} : null,
            offset);
        } else if (this.perspective) throw new Error('Perspective requires an updated Blockdia renderer');
        const maskCostume = this.costumeMask &&
            this.getCostumes()[this.getCostumeIndexByName(this.costumeMask.costume)];
        if (this.renderer.updateDrawableCostumeMask) {
            this.renderer.updateDrawableCostumeMask(id, maskCostume ?
                {...this.costumeMask, skinId: maskCostume.skinId} : null);
        } else if (maskCostume) throw new Error('Costume masks require an updated Blockdia renderer');
    }

    /**
     * Set the direction.
     * @param {!number} direction New direction.
     */
    setDirection (direction) { // used by compiler
        if (this.isStage) {
            return;
        }
        if (!isFinite(direction)) {
            return;
        }
        // Keep direction between -179 and +180.
        this.direction = MathUtil.wrapClamp(direction, -179, 180);
        if (this.renderer) {
            const {direction: renderedDirection, scale} = this._getRenderedDirectionAndScale();
            this.renderer.updateDrawableDirectionScale(this.drawableID, renderedDirection, scale);
            if (this.componentController) this.componentController.sync();
            if (this.visible) {
                this.emitVisualChange();
                this.runtime.requestRedraw();
            }
        }
        this.runtime.requestTargetsUpdate(this);
    }

    /**
     * Set draggability; i.e., whether it's able to be dragged in the player
     * @param {!boolean} draggable True if should be draggable.
     */
    setDraggable (draggable) {
        if (this.isStage) return;
        this.draggable = !!draggable;
        this.runtime.requestTargetsUpdate(this);
    }

    /** @returns {boolean} Visibility after applying all ancestor containers. */
    isEffectivelyVisible () {
        return this.visible && this._containerVisible;
    }

    updateContainerVisibility () {
        if (!this.isEffectivelyVisible() && this.componentController) this.componentController.cancel();
        if (this.renderer && this.drawableID !== null) {
            this.renderer.updateDrawableVisible(this.drawableID, this.isEffectivelyVisible());
            if (this.componentController) this.componentController.sync();
            this.emitVisualChange();
            const bubble = this.getCustomState('Scratch.looks');
            if (bubble && bubble.drawableId !== null) {
                this.renderer.updateDrawableVisible(bubble.drawableId, this.isEffectivelyVisible());
            }
            this.runtime.requestRedraw();
        }
    }

    /**
     * Set the sprite's own visibility, independently of its containers.
     * @param {boolean} visible True if the sprite should be shown.
     */
    setVisible (visible) { // used by compiler
        if (this.isStage) {
            return;
        }
        this.visible = !!visible;
        if (!this.visible && this.componentController) this.componentController.cancel();
        if (this.renderer) {
            this.renderer.updateDrawableVisible(this.drawableID, this.isEffectivelyVisible());
            if (this.componentController) this.componentController.sync();
            if (this.visible) {
                this.emitVisualChange();
                this.runtime.requestRedraw();
            }
        }
        this.runtime.requestTargetsUpdate(this);
    }

    /**
     * Set size, as a percentage of the costume size.
     * @param {!number} size Size of rendered target, as % of costume size.
     */
    setSize (size) { // used by compiler
        if (this.isStage) {
            return;
        }
        if (this.renderer) {
            // Clamp to scales relative to costume and stage size.
            // See original ScratchSprite.as:setSize.
            const costumeSize = this.componentController ? this.componentController.getSize() :
                this.renderer.getCurrentSkinSize(this.drawableID);
            const origW = costumeSize[0];
            const origH = costumeSize[1];
            const fencing = this.runtime.runtimeOptions.fencing;
            const minScale = fencing ? Math.min(1, Math.max(5 / origW, 5 / origH)) : 0;
            const maxScale = fencing ? Math.min(
                (1.5 * this.runtime.stageWidth) / origW,
                (1.5 * this.runtime.stageHeight) / origH
            ) : Infinity;
            this.size = MathUtil.clamp(size / 100, minScale, maxScale) * 100;
            const {direction, scale} = this._getRenderedDirectionAndScale();
            this.renderer.updateDrawableDirectionScale(this.drawableID, direction, scale);
            if (this.componentController) this.componentController.sync();
            if (this.visible) {
                this.emitVisualChange();
                this.runtime.requestRedraw();
            }
        } else {
            // tw: setSize should update size even without a renderer
            // needed by tw-change-size-does-not-use-rounded-size.sb3 test
            this.size = size;
        }
        this.runtime.requestTargetsUpdate(this);
    }

    /**
     * Set a particular graphic effect value.
     * @param {!string} effectName Name of effect (see `RenderedTarget.prototype.effects`).
     * @param {!number} value Numerical magnitude of effect.
     */
    setEffect (effectName, value) { // used by compiler
        if (!Object.prototype.hasOwnProperty.call(this.effects, effectName)) return;
        this.effects[effectName] = value;
        if (this.renderer) {
            this.renderer.updateDrawableEffect(this.drawableID, effectName, value);
            if (this.componentController) this.componentController.sync();
            if (this.visible) {
                this.emitVisualChange();
                this.runtime.requestRedraw();
            }
        }
    }

    /**
     * Clear all graphic effects on this rendered target.
     */
    clearEffects () { // used by compiler
        for (const effectName in this.effects) {
            if (!Object.prototype.hasOwnProperty.call(this.effects, effectName)) continue;
            this.effects[effectName] = 0;
        }
        if (this.renderer) {
            for (const effectName in this.effects) {
                if (!Object.prototype.hasOwnProperty.call(this.effects, effectName)) continue;
                this.renderer.updateDrawableEffect(this.drawableID, effectName, 0);
            }
            if (this.componentController) this.componentController.sync();
            if (this.visible) {
                this.emitVisualChange();
                this.runtime.requestRedraw();
            }
        }
    }

    /**
     * Set the current costume.
     * @param {number} index New index of costume.
     */
    setCostume (index) {
        // Keep the costume index within possible values.
        index = Math.round(index);
        if (index === Infinity || index === -Infinity || !index) {
            index = 0;
        }

        this.currentCostume = MathUtil.wrapClamp(
            index, 0, this.sprite.costumes.length - 1
        );
        if (this.renderer) {
            if (this.componentController) {
                this.componentController.sync();
            } else {
                const costume = this.sprite.costumes[this.currentCostume];
                this.renderer.updateDrawableSkinId(this.drawableID, costume.skinId);
                this.syncDrawableGeometry(this.drawableID, costume);
            }
            if (this.visible) {
                this.emitVisualChange();
                this.runtime.requestRedraw();
            }
        }
        this.runtime.requestTargetsUpdate(this);
    }

    /**
     * Add a costume, taking care to avoid duplicate names.
     * @param {!object} costumeObject Object representing the costume.
     * @param {?int} index Index at which to add costume
     */
    addCostume (costumeObject, index) {
        if (typeof index === 'number' && !isNaN(index)) {
            this.sprite.addCostumeAt(costumeObject, index);
        } else {
            this.sprite.addCostumeAt(costumeObject, this.sprite.costumes.length);
        }
    }

    /**
     * Rename a costume, taking care to avoid duplicate names.
     * @param {int} costumeIndex - the index of the costume to be renamed.
     * @param {string} newName - the desired new name of the costume (will be modified if already in use).
     */
    renameCostume (costumeIndex, newName) {
        const usedNames = this.sprite.costumes
            .filter((costume, index) => costumeIndex !== index)
            .map(costume => costume.name);
        const oldName = this.getCostumes()[costumeIndex].name;
        const newUnusedName = StringUtil.unusedName(newName, usedNames);
        this.getCostumes()[costumeIndex].name = newUnusedName;
        for (const target of this.sprite.clones) {
            if (target.costumeMask && target.costumeMask.costume === oldName) {
                target.costumeMask.costume = newUnusedName;
            }
            if (target.componentController) {
                for (const part of target.component.parts) {
                    if (part.costume === oldName) part.costume = newUnusedName;
                }
            }
            target.updateAllDrawableProperties();
        }


        if (this.isStage) {
            // Since this is a backdrop, go through all targets and
            // update any blocks referencing the old backdrop name
            const targets = this.runtime.targets;
            for (let i = 0; i < targets.length; i++) {
                const currTarget = targets[i];
                currTarget.blocks.updateAssetName(oldName, newUnusedName, 'backdrop');
            }
        } else {
            this.blocks.updateAssetName(oldName, newUnusedName, 'costume');
        }

    }

    /**
     * Delete a costume by index.
     * @param {number} index Costume index to be deleted
     * @return {?object} The costume that was deleted or null
     * if the index was out of bounds of the costumes list or
     * this target only has one costume.
     */
    deleteCostume (index) {
        if (this.sprite.clones.some(target => target.componentController &&
            target.component.parts.some(part => this.getCostumes()[index] &&
                part.costume === this.getCostumes()[index].name))) return null;
        const originalCostumeCount = this.sprite.costumes.length;
        if (originalCostumeCount === 1) return null;

        if (index < 0 || index >= originalCostumeCount) {
            return null;
        }

        const deletedCostume = this.sprite.deleteCostumeAt(index);
        for (const target of this.sprite.clones) {
            if (target.costumeMask && target.costumeMask.costume === deletedCostume.name) target.costumeMask = null;
        }


        if (index === this.currentCostume && index === originalCostumeCount - 1) {
            this.setCostume(index - 1);
        } else if (index < this.currentCostume) {
            this.setCostume(this.currentCostume - 1);
        } else {
            this.setCostume(this.currentCostume);
        }

        for (const target of this.sprite.clones) {
            if (target !== this) {
                target.setCostume(target.currentCostume > index ?
                    target.currentCostume - 1 : Math.min(target.currentCostume, this.sprite.costumes.length - 1));
            }
        }

        this.runtime.requestTargetsUpdate(this);
        return deletedCostume;
    }

    /**
     * Add a sound, taking care to avoid duplicate names.
     * @param {!object} soundObject Object representing the sound.
     * @param {?int} index Index at which to add costume
     */
    addSound (soundObject, index) {
        const usedNames = this.sprite.sounds.map(sound => sound.name);
        soundObject.name = StringUtil.unusedName(soundObject.name, usedNames);
        if (typeof index === 'number' && !isNaN(index)) {
            this.sprite.sounds.splice(index, 0, soundObject);
        } else {
            this.sprite.sounds.push(soundObject);
        }
    }

    /**
     * Rename a sound, taking care to avoid duplicate names.
     * @param {int} soundIndex - the index of the sound to be renamed.
     * @param {string} newName - the desired new name of the sound (will be modified if already in use).
     */
    renameSound (soundIndex, newName) {
        const usedNames = this.sprite.sounds
            .filter((sound, index) => soundIndex !== index)
            .map(sound => sound.name);
        const oldName = this.sprite.sounds[soundIndex].name;
        const newUnusedName = StringUtil.unusedName(newName, usedNames);
        this.sprite.sounds[soundIndex].name = newUnusedName;
        this.blocks.updateAssetName(oldName, newUnusedName, 'sound');
    }

    /**
     * Delete a sound by index.
     * @param {number} index Sound index to be deleted
     * @return {object} The deleted sound object, or null if no sound was deleted.
     */
    deleteSound (index) {
        // Make sure the sound index is not out of bounds
        if (index < 0 || index >= this.sprite.sounds.length) {
            return null;
        }
        // Delete the sound at the given index
        const deletedSound = this.sprite.sounds.splice(index, 1)[0];
        this.runtime.requestTargetsUpdate(this);
        return deletedSound;
    }

    /**
     * Update the rotation style.
     * @param {!string} rotationStyle New rotation style.
     */
    setRotationStyle (rotationStyle) { // used by compiler
        if (rotationStyle === RenderedTarget.ROTATION_STYLE_NONE) {
            this.rotationStyle = RenderedTarget.ROTATION_STYLE_NONE;
        } else if (rotationStyle === RenderedTarget.ROTATION_STYLE_ALL_AROUND) {
            this.rotationStyle = RenderedTarget.ROTATION_STYLE_ALL_AROUND;
        } else if (rotationStyle === RenderedTarget.ROTATION_STYLE_LEFT_RIGHT) {
            this.rotationStyle = RenderedTarget.ROTATION_STYLE_LEFT_RIGHT;
        }
        if (this.renderer) {
            const {direction, scale} = this._getRenderedDirectionAndScale();
            this.renderer.updateDrawableDirectionScale(this.drawableID, direction, scale);
            if (this.componentController) this.componentController.sync();
            if (this.visible) {
                this.emitVisualChange();
                this.runtime.requestRedraw();
            }
        }
        this.runtime.requestTargetsUpdate(this);
    }

    /**
     * Get a costume index of this rendered target, by name of the costume.
     * @param {?string} costumeName Name of a costume.
     * @return {number} Index of the named costume, or -1 if not present.
     */
    getCostumeIndexByName (costumeName) {
        const costumes = this.getCostumes();
        for (let i = 0; i < costumes.length; i++) {
            if (costumes[i].name === costumeName) {
                return i;
            }
        }
        return -1;
    }

    /**
     * Get a costume of this rendered target by id.
     * @return {object} current costume
     */
    getCurrentCostume () {
        return this.getCostumes()[this.currentCostume];
    }

    /**
     * Get full costume list
     * @return {object[]} list of costumes
     */
    getCostumes () { // used by compiler
        return this.sprite.costumes;
    }

    /**
     * Reorder costume list by moving costume at costumeIndex to newIndex.
     * @param {!number} costumeIndex Index of the costume to move.
     * @param {!number} newIndex New index for that costume.
     * @returns {boolean} If a change occurred (i.e. if the indices do not match)
     */
    reorderCostume (costumeIndex, newIndex) {
        newIndex = MathUtil.clamp(newIndex, 0, this.sprite.costumes.length - 1);
        costumeIndex = MathUtil.clamp(costumeIndex, 0, this.sprite.costumes.length - 1);

        if (newIndex === costumeIndex) return false;

        const currentCostume = this.getCurrentCostume();
        const costume = this.sprite.costumes[costumeIndex];

        // Use the sprite method for deleting costumes because setCostume is handled manually
        this.sprite.deleteCostumeAt(costumeIndex);

        this.sprite.addCostumeAt(costume, newIndex);

        this.currentCostume = this.getCostumeIndexByName(currentCostume.name);
        return true;
    }

    /**
     * Reorder sound list by moving sound at soundIndex to newIndex.
     * @param {!number} soundIndex Index of the sound to move.
     * @param {!number} newIndex New index for that sound.
     * @returns {boolean} If a change occurred (i.e. if the indices do not match)
     */
    reorderSound (soundIndex, newIndex) {
        newIndex = MathUtil.clamp(newIndex, 0, this.sprite.sounds.length - 1);
        soundIndex = MathUtil.clamp(soundIndex, 0, this.sprite.sounds.length - 1);

        if (newIndex === soundIndex) return false;

        const sound = this.sprite.sounds[soundIndex];
        this.deleteSound(soundIndex);
        this.addSound(sound, newIndex);
        return true;
    }

    /**
     * Get full sound list
     * @return {object[]} list of sounds
     */
    getSounds () {
        return this.sprite.sounds;
    }

    /**
     * Update all drawable properties for this rendered target.
     * Use when a batch has changed, e.g., when the drawable is first created.
     */
    updateAllDrawableProperties () {
        if (this.componentController) {
            this.componentController.sync();
            this.runtime.requestRedraw();
            this.runtime.requestTargetsUpdate(this);
            return;
        }
        if (this.renderer) {
            const {direction, scale} = this._getRenderedDirectionAndScale();
            this.renderer.updateDrawablePosition(this.drawableID, [this.x, this.y]);
            this.renderer.updateDrawableDirectionScale(this.drawableID, direction, scale);
            this.renderer.updateDrawableVisible(this.drawableID, this.isEffectivelyVisible());

            const costume = this.getCostumes()[this.currentCostume];
            this.renderer.updateDrawableSkinId(this.drawableID, costume.skinId);
            this.syncDrawableGeometry(this.drawableID, costume);

            for (const effectName in this.effects) {
                if (!Object.prototype.hasOwnProperty.call(this.effects, effectName)) continue;
                this.renderer.updateDrawableEffect(this.drawableID, effectName, this.effects[effectName]);
            }

            if (this.visible) {
                this.emitVisualChange();
                this.runtime.requestRedraw();
            }
        }
        this.runtime.requestTargetsUpdate(this);
    }

    /**
     * Return the human-readable name for this rendered target, e.g., the sprite's name.
     * @override
     * @returns {string} Human-readable name.
     */
    getName () {
        return this.sprite.name;
    }

    /**
     * Return whether this rendered target is a sprite (not a clone, not the stage).
     * @return {boolean} True if not a clone and not the stage.
     */
    isSprite () {
        return !this.isStage && this.isOriginal;
    }

    /**
     * Return the rendered target's tight bounding box.
     * Includes top, left, bottom, right attributes in Scratch coordinates.
     * @return {?object} Tight bounding box, or null.
     */
    getBounds () {
        if (this.renderer) {
            return this.componentController ? this._componentBounds() :
                this.runtime.renderer.getBounds(this.drawableID);
        }
        return null;
    }

    /**
     * Return the bounding box around a slice of the top 8px of the rendered target.
     * Includes top, left, bottom, right attributes in Scratch coordinates.
     * @return {?object} Tight bounding box, or null.
     */
    getBoundsForBubble () {
        if (this.renderer) {
            return this.componentController ? this._componentBounds() :
                this.runtime.renderer.getBoundsForBubble(this.drawableID);
        }
        return null;
    }

    /**
     * Return whether this target is touching the mouse, an edge, or a sprite.
     * @param {string} requestedObject an id for mouse or edge, or a sprite name.
     * @return {boolean} True if the sprite is touching the object.
     */
    isTouchingObject (requestedObject) { // used by compiler
        if (requestedObject === '_mouse_') {
            if (!this.runtime.ioDevices.mouse) return false;
            const mouseX = this.runtime.ioDevices.mouse.getClientX();
            const mouseY = this.runtime.ioDevices.mouse.getClientY();
            return this.isTouchingPoint(mouseX, mouseY);
        } else if (requestedObject === '_edge_') {
            return this.isTouchingEdge();
        }
        return this.isTouchingSprite(requestedObject);
    }

    /**
     * Return whether touching a point.
     * @param {number} x X coordinate of test point.
     * @param {number} y Y coordinate of test point.
     * @return {boolean} True iff the rendered target is touching the point.
     */
    isTouchingPoint (x, y) {
        if (this.renderer) {
            return this.getDrawableIDs(true).some(id => this.renderer.drawableTouching(id, x, y));
        }
        return false;
    }

    /**
     * Return whether touching a stage edge.
     * @return {boolean} True iff the rendered target is touching the stage edge.
     */
    isTouchingEdge () {
        if (this.renderer) {
            const stageWidth = this.runtime.stageWidth;
            const stageHeight = this.runtime.stageHeight;
            const bounds = this.getBounds();
            if (bounds.left < -stageWidth / 2 ||
                bounds.right > stageWidth / 2 ||
                bounds.top > stageHeight / 2 ||
                bounds.bottom < -stageHeight / 2) {
                return true;
            }
        }
        return false;
    }

    /**
     * Return whether touching a named sprite (including clones) or an exact public instance reference.
     * @param {string} spriteName Sprite name or public ID.
     * @return {boolean} True iff touching one of the selected instances.
     */
    isTouchingSprite (spriteName) {
        spriteName = Cast.toString(spriteName);
        const firstClone = this.runtime.resolveTargetReference(spriteName);
        if (!firstClone || !this.renderer) {
            return false;
        }
        // Filter out dragging targets. This means a sprite that is being dragged
        // can detect other sprites using touching <sprite>, but cannot be detected
        // by other sprites while it is being dragged. This matches Scratch 2.0 behavior.
        const candidates = firstClone.publicId === spriteName ? [firstClone] : firstClone.sprite.clones;
        const drawableCandidates = candidates.filter(clone => !clone.dragging && clone !== this)
            .reduce((ids, clone) => ids.concat(clone.getDrawableIDs(true)), []);
        return this.getDrawableIDs(true).some(id => this.renderer.isTouchingDrawables(id, drawableCandidates));
    }

    /**
     * Return whether touching a color.
     * @param {Array.<number>} rgb [r,g,b], values between 0-255.
     * @return {Promise.<boolean>} True iff the rendered target is touching the color.
     */
    isTouchingColor (rgb) { // used by compiler
        if (this.renderer) {
            return this.getDrawableIDs(true).some(id =>
                this.renderer.isTouchingColor(id, rgb, null, this.getDrawableIDs()));
        }
        return false;
    }

    /**
     * Return whether rendered target's color is touching a color.
     * @param {object} targetRgb {Array.<number>} [r,g,b], values between 0-255.
     * @param {object} maskRgb {Array.<number>} [r,g,b], values between 0-255.
     * @return {Promise.<boolean>} True iff the color is touching the color.
     */
    colorIsTouchingColor (targetRgb, maskRgb) { // used by compiler
        if (this.renderer) {
            return this.getDrawableIDs(true).some(id =>
                this.renderer.isTouchingColor(id, targetRgb, maskRgb, this.getDrawableIDs()));
        }
        return false;
    }

    getLayerOrder () {
        if (this.renderer) {
            return this.renderer.getDrawableOrder(this.drawableID);
        }
        return null;
    }

    /**
     * Move to the front layer.
     */
    goToFront () { // This should only ever be used for sprites // used by compiler
        if (this.renderer) {
            // Let the renderer re-order the sprite based on its knowledge
            // of what layers are present
            this.renderer.setDrawableOrder(this.drawableID, Infinity, StageLayering.SPRITE_LAYER);
        }

        this.runtime.setExecutablePosition(this, Infinity);
        this.runtime.spriteContainers.refreshExecutableOrder();
    }

    /**
     * Move to the back layer.
     */
    goToBack () { // This should only ever be used for sprites // used by compiler
        if (this.renderer) {
            // Let the renderer re-order the sprite based on its knowledge
            // of what layers are present
            this.renderer.setDrawableOrder(this.drawableID, -Infinity, StageLayering.SPRITE_LAYER, false);
        }

        this.runtime.setExecutablePosition(this, -Infinity);
        this.runtime.spriteContainers.refreshExecutableOrder();
    }

    /**
     * Move forward a number of layers.
     * @param {number} nLayers How many layers to go forward.
     */
    goForwardLayers (nLayers) { // used by compiler
        if (this.renderer) {
            this.renderer.setDrawableOrder(this.drawableID, nLayers, StageLayering.SPRITE_LAYER, true);
        }

        this.runtime.moveExecutable(this, nLayers);
        this.runtime.spriteContainers.refreshExecutableOrder();
    }

    /**
     * Move backward a number of layers.
     * @param {number} nLayers How many layers to go backward.
     */
    goBackwardLayers (nLayers) { // used by compiler
        if (this.renderer) {
            this.renderer.setDrawableOrder(this.drawableID, -nLayers, StageLayering.SPRITE_LAYER, true);
        }

        this.runtime.moveExecutable(this, -nLayers);
        this.runtime.spriteContainers.refreshExecutableOrder();
    }

    /**
     * Move behind some other rendered target.
     * @param {!RenderedTarget} other Other rendered target to move behind.
     */
    goBehindOther (other) {
        if (this.renderer) {
            const otherLayer = this.renderer.setDrawableOrder(
                other.drawableID, 0, StageLayering.SPRITE_LAYER, true);
            this.renderer.setDrawableOrder(this.drawableID, otherLayer, StageLayering.SPRITE_LAYER);
        }

        const executionPosition = this.runtime.executableTargets.indexOf(other);
        this.runtime.setExecutablePosition(this, executionPosition);
        this.runtime.spriteContainers.refreshExecutableOrder();
    }

    /**
     * Keep a desired position within a fence.
     * @param {number} newX New desired X position.
     * @param {number} newY New desired Y position.
     * @param {object=} optFence Optional fence with left, right, top bottom.
     * @return {Array.<number>} Fenced X and Y coordinates.
     */
    keepInFence (newX, newY, optFence) {
        let fence = optFence;
        if (!fence) {
            fence = {
                left: -this.runtime.stageWidth / 2,
                right: this.runtime.stageWidth / 2,
                top: this.runtime.stageHeight / 2,
                bottom: -this.runtime.stageHeight / 2
            };
        }
        const bounds = this.getBounds();
        if (!bounds) return;
        // Adjust the known bounds to the target position.
        const current = this.getWorldPosition();
        const next = this.localToWorld(newX, newY);
        bounds.left += next[0] - current[0];
        bounds.right += next[0] - current[0];
        bounds.top += next[1] - current[1];
        bounds.bottom += next[1] - current[1];
        // Find how far we need to move the target position.
        let dx = 0;
        let dy = 0;
        if (bounds.left < fence.left) {
            dx += fence.left - bounds.left;
        }
        if (bounds.right > fence.right) {
            dx += fence.right - bounds.right;
        }
        if (bounds.top > fence.top) {
            dy += fence.top - bounds.top;
        }
        if (bounds.bottom < fence.bottom) {
            dy += fence.bottom - bounds.bottom;
        }
        const local = this.worldToLocal(next[0] + dx, next[1] + dy);
        return local.every(Number.isFinite) ? local : [newX, newY];
    }

    /**
     * Make a clone, copying any run-time properties.
     * If we've hit the global clone limit, returns null.
     * @param {object} options Optional container membership and deferred hat startup.
     * @return {RenderedTarget} New clone.
     */
    makeClone (options = {}) {
        if (!this.runtime.clonesAvailable() || this.isStage) {
            if (!this.isStage) {
                logCloneLimit(this.runtime, options.logContext?.subjectName || this.getName(), options.logContext);
            }
            if (options.onFailure) options.onFailure(this.isStage ? 'CANNOT_CLONE_STAGE' : 'CLONE_LIMIT');
            return null; // Hit max clone limit, or this is the stage.
        }
        this.runtime.changeCloneCounter(1);
        const cloneIndex = this.sprite.clones.length;
        let newClone;
        try {
            newClone = this.sprite.createClone(null, options.cloneId, options.onFailure);
            if (!newClone) {
                this.runtime.changeCloneCounter(-1);
                return null;
            }
            const paths = options.containerPaths || this._containerClonePaths;
            newClone._containerClonePaths = paths ? paths.slice() : null;
            // Copy all properties.
            newClone.x = this.x;
            newClone.y = this.y;
            newClone.direction = this.direction;
            newClone.draggable = this.draggable;
            newClone.visible = this.visible;
            newClone.size = this.size;
            newClone.stretch = {...this.stretch};
            newClone.nineSlice = this.nineSlice ? {...this.nineSlice} : null;
            newClone.clipShape = GraphicGeometry.copyClip(this.clipShape);
            newClone.perspective = GraphicGeometry.perspective(this.perspective);
            newClone.costumeMask = GraphicGeometry.costumeMask(this.costumeMask);
            newClone.currentCostume = this.currentCostume;
            newClone.rotationStyle = this.rotationStyle;
            newClone.effects = Clone.simple(this.effects);
            newClone.variables = this.duplicateVariables();
            newClone._edgeActivatedHatValues = Clone.simple(this._edgeActivatedHatValues);
            if (this.componentController) {
                newClone.component = ComponentModel.copy(this.component);
                newClone.componentController = new ComponentController(newClone);
            } else if (this.component) {
                newClone.component = ComponentModel.copy(this.component);
                newClone.componentError = this.componentError;
            }
            newClone.initDrawable(StageLayering.SPRITE_LAYER, options.startHats !== false);
            newClone.updateAllDrawableProperties();
            return newClone;
        } catch (error) {
            // createClone registers the member before firing targetWasCreated, which can throw
            // before it returns. Clean up that member even if newClone was never assigned.
            const failedClone = newClone || this.sprite.clones[cloneIndex];
            if (failedClone) {
                if (this.runtime.targets.includes(failedClone)) this.runtime.disposeTarget(failedClone);
                else failedClone.dispose();
                this.runtime.spriteContainers.sync();
            } else {
                this.runtime.changeCloneCounter(-1);
            }
            throw error;
        }
    }

    /**
     * Make a duplicate using a duplicate sprite.
     * @return {RenderedTarget} New clone.
     */
    duplicate () {
        return this.sprite.duplicate().then(newSprite => {
            const newTarget = newSprite.createClone();
            // Copy all properties.
            // @todo refactor with clone methods
            newTarget.x = (Math.random() - 0.5) * 400 / 2;
            newTarget.y = (Math.random() - 0.5) * 300 / 2;
            newTarget.direction = this.direction;
            newTarget.draggable = this.draggable;
            newTarget.visible = this.visible;
            newTarget.size = this.size;
            newTarget.stretch = {...this.stretch};
            newTarget.nineSlice = this.nineSlice ? {...this.nineSlice} : null;
            newTarget.clipShape = GraphicGeometry.copyClip(this.clipShape);
            newTarget.perspective = GraphicGeometry.perspective(this.perspective);
            newTarget.costumeMask = GraphicGeometry.costumeMask(this.costumeMask);
            newTarget.currentCostume = this.currentCostume;
            newTarget.rotationStyle = this.rotationStyle;
            newTarget.effects = JSON.parse(JSON.stringify(this.effects));
            newTarget.variables = this.duplicateVariables(newTarget.blocks);
            if (this.componentController) newTarget.setComponent(this.component);
            else if (this.component) {
                newTarget.component = ComponentModel.copy(this.component);
                newTarget.componentError = this.componentError;
            }
            newTarget.updateAllDrawableProperties();
            return newTarget;
        });
    }

    /**
     * Called when the project receives a "green flag."
     * For a rendered target, this clears graphic effects.
     */
    onGreenFlag () {
        this.clearEffects();
    }

    /**
     * Called when the project receives a "stop all"
     * Stop all sounds and clear graphic effects.
     */
    onStopAll () {
        if (this.componentController) this.componentController.cancel();
        this.clearEffects();
    }

    /**
     * Post/edit sprite info.
     * @param {object} data An object with sprite info data to set.
     */
    postSpriteInfo (data) {
        const force = Object.prototype.hasOwnProperty.call(data, 'force') ? data.force : null;
        const isXChanged = Object.prototype.hasOwnProperty.call(data, 'x');
        const isYChanged = Object.prototype.hasOwnProperty.call(data, 'y');
        if (isXChanged || isYChanged) {
            this.setXY(isXChanged ? data.x : this.x, isYChanged ? data.y : this.y, force);
        }
        if (Object.prototype.hasOwnProperty.call(data, 'direction')) {
            this.setDirection(data.direction);
        }
        if (Object.prototype.hasOwnProperty.call(data, 'draggable')) {
            this.setDraggable(data.draggable);
        }
        if (Object.prototype.hasOwnProperty.call(data, 'rotationStyle')) {
            this.setRotationStyle(data.rotationStyle);
        }
        if (Object.prototype.hasOwnProperty.call(data, 'visible')) {
            this.setVisible(data.visible);
        }
        if (Object.prototype.hasOwnProperty.call(data, 'size')) {
            this.setSize(data.size);
        }
    }

    /**
     * Put the sprite into the drag state. While in effect, setXY must be forced
     */
    startDrag () {
        this.dragging = true;
        // The standard target drag owns this gesture from now on. Do not let a
        // pending component interaction resume when stopDrag runs before mouse-up.
        if (this.componentController) this.componentController.cancel();
    }

    /**
     * Remove the sprite from the drag state.
     */
    stopDrag () {
        this.dragging = false;
    }


    /**
     * Serialize sprite info, used when emitting events about the sprite
     * @returns {object} Sprite data as a simple object
     */
    toJSON () {
        const costumes = this.getCostumes();
        return {
            component: this.component ? ComponentModel.copy(this.component) : null,
            componentError: this.componentError,
            id: this.id,
            name: this.getName(),
            isStage: this.isStage,
            x: this.x,
            y: this.y,
            size: this.size,
            stretch: {...this.stretch},
            nineSlice: this.nineSlice ? {...this.nineSlice} : null,
            clipShape: GraphicGeometry.copyClip(this.clipShape),
            perspective: GraphicGeometry.perspective(this.perspective),
            costumeMask: GraphicGeometry.costumeMask(this.costumeMask),
            direction: this.direction,
            draggable: this.draggable,
            currentCostume: this.currentCostume,
            costume: costumes[this.currentCostume],
            costumeCount: costumes.length,
            visible: this.visible,
            rotationStyle: this.rotationStyle,
            comments: this.comments,
            blocks: this.blocks._blocks,
            variables: this.variables,
            costumes: costumes,
            sounds: this.getSounds(),
            textToSpeechLanguage: this.textToSpeechLanguage,
            tempo: this.tempo,
            volume: this.volume,
            videoTransparency: this.videoTransparency,
            videoState: this.videoState

        };
    }

    /**
     * Dispose, destroying any run-time properties.
     */
    dispose () {
        this.runtime.targetReferences.release(this);
        if (!this.isOriginal) {
            this.runtime.changeCloneCounter(-1);
        }
        this.runtime.stopForTarget(this);
        this.runtime.removeExecutable(this);
        this.sprite.removeClone(this);
        if (this.renderer && this.drawableID !== null) {
            if (this.componentController) this.componentController.dispose();
            else {
                this.renderer.destroyDrawable(this.drawableID, this.isStage ?
                    StageLayering.BACKGROUND_LAYER :
                    StageLayering.SPRITE_LAYER);
            }
            if (this.visible) {
                this.emitVisualChange();
                this.runtime.requestRedraw();
            }
        }
    }
}

module.exports = RenderedTarget;
