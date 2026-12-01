/**
 * Mode Switcher for SillyTavern
 *
 * A "mode" bundles a connection profile, a preset and a set of extension
 * on/off states. One click applies the whole bundle.
 *
 * Note: SillyTavern only loads/unloads extensions on page load, so when a mode
 * changes any extension's state the page reloads once after the profile and
 * preset have been applied and saved.
 */

import { eventSource, event_types, saveSettings, saveSettingsDebounced, main_api } from '../../../../script.js';
import {
    extension_settings,
    extensionNames,
    enableExtension,
    disableExtension,
    getExtensionManifest,
} from '../../../extensions.js';
import { getPresetManager } from '../../../preset-manager.js';
import { SlashCommandParser } from '../../../slash-commands/SlashCommandParser.js';
import { SlashCommand } from '../../../slash-commands/SlashCommand.js';
import { ARGUMENT_TYPE, SlashCommandArgument } from '../../../slash-commands/SlashCommandArgument.js';
import { SlashCommandEnumValue } from '../../../slash-commands/SlashCommandEnumValue.js';
import { uuidv4, escapeHtml } from '../../../utils.js';
import { Popup, callGenericPopup, POPUP_TYPE, POPUP_RESULT } from '../../../popup.js';

const MODULE = 'modeSwitcher';
const PENDING_KEY = 'modeSwitcher_pendingApply';

// Internal name of this extension, e.g. "third-party/SillyTavern-ModeSwitcher"
const SELF_NAME = (() => {
    const match = decodeURIComponent(import.meta.url).match(/\/scripts\/extensions\/(third-party\/[^/]+)\//);
    return match ? match[1] : 'third-party/SillyTavern-ModeSwitcher';
})();

// Extensions that should never be toggled by a mode
const PROTECTED_EXTENSIONS = [SELF_NAME, 'connection-manager'];

const PRESET_APIS = [
    { id: 'openai', label: 'Chat Completion' },
    { id: 'textgenerationwebui', label: 'Text Completion' },
    { id: 'kobold', label: 'KoboldAI' },
    { id: 'novel', label: 'NovelAI' },
];

const DEFAULT_SETTINGS = {
    modes: [],
    activeModeId: null,
};

let applying = false;

/* ------------------------------------------------------------------ */
/* Settings helpers                                                    */
/* ------------------------------------------------------------------ */

function settings() {
    return extension_settings[MODULE];
}

function loadSettings() {
    extension_settings[MODULE] = extension_settings[MODULE] || structuredClone(DEFAULT_SETTINGS);
    for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
        if (extension_settings[MODULE][key] === undefined) {
            extension_settings[MODULE][key] = structuredClone(value);
        }
    }
}

function getMode(id) {
    return settings().modes.find(m => m.id === id);
}

function findModeByName(name) {
    const lower = String(name).trim().toLowerCase();
    return settings().modes.find(m => m.name.toLowerCase() === lower);
}

function newMode(name) {
    return {
        id: uuidv4(),
        name,
        icon: '',
        profileId: '',
        profileName: '',
        presetApi: currentPresetApi(),
        presetName: '',
        extensions: {}, // { [internalName]: 'on' | 'off' }
    };
}

function getProfiles() {
    return extension_settings.connectionManager?.profiles ?? [];
}

function currentPresetApi() {
    if (main_api === 'koboldhorde') return 'kobold';
    return PRESET_APIS.some(a => a.id === main_api) ? main_api : 'openai';
}

function findProfile(mode) {
    const profiles = getProfiles();
    return profiles.find(p => p.id === mode.profileId) ?? profiles.find(p => mode.profileName && p.name === mode.profileName);
}

/** Which preset list a mode uses: follows its profile's API, else the current API. */
function presetApiForProfile(profile) {
    if (!profile) return currentPresetApi();
    if (profile.mode === 'cc') return 'openai';
    if (profile.api === 'kobold' || profile.api === 'koboldhorde') return 'kobold';
    if (profile.api === 'novel') return 'novel';
    return 'textgenerationwebui';
}

function isExtensionEnabled(name) {
    return !extension_settings.disabledExtensions.includes(name);
}

function getToggleableExtensions() {
    return extensionNames
        .filter(name => !PROTECTED_EXTENSIONS.includes(name))
        .map(name => ({
            name,
            displayName: getExtensionManifest(name)?.display_name || name.replace(/^third-party\//, ''),
            thirdParty: name.startsWith('third-party/'),
        }))
        .sort((a, b) => Number(b.thirdParty) - Number(a.thirdParty) || a.displayName.localeCompare(b.displayName));
}

/* ------------------------------------------------------------------ */
/* Applying a mode                                                     */
/* ------------------------------------------------------------------ */

async function applyProfile(mode) {
    const select = /** @type {HTMLSelectElement} */ (document.getElementById('connection_profiles'));
    if (!select) {
        toastr.warning('Connection Profiles extension is not active; skipping profile.', 'Mode Switcher');
        return;
    }

    const profiles = getProfiles();
    const profile = profiles.find(p => p.id === mode.profileId) ?? profiles.find(p => p.name === mode.profileName);
    if (!profile) {
        toastr.warning(`Connection profile "${mode.profileName || mode.profileId}" not found.`, 'Mode Switcher');
        return;
    }

    const index = Array.from(select.options).findIndex(o => o.value === profile.id);
    if (index < 0) {
        toastr.warning(`Connection profile "${profile.name}" is not in the list.`, 'Mode Switcher');
        return;
    }

    const loaded = new Promise(resolve => {
        eventSource.once(event_types.CONNECTION_PROFILE_LOADED, resolve);
        setTimeout(resolve, 20000); // safety net
    });
    select.selectedIndex = index;
    select.dispatchEvent(new Event('change'));
    await loaded;
}

async function applyPreset(mode) {
    const manager = getPresetManager(mode.presetApi);
    if (!manager) {
        toastr.warning(`No preset manager for "${mode.presetApi}".`, 'Mode Switcher');
        return;
    }
    const value = manager.findPreset(mode.presetName);
    if (value === undefined || value === null) {
        toastr.warning(`Preset "${mode.presetName}" not found.`, 'Mode Switcher');
        return;
    }
    await manager.selectPreset(value);
}

function getExtensionChanges(mode) {
    const changes = [];
    for (const [name, wanted] of Object.entries(mode.extensions ?? {})) {
        if (PROTECTED_EXTENSIONS.includes(name) || !extensionNames.includes(name)) continue;
        const enabled = isExtensionEnabled(name);
        if (wanted === 'on' && !enabled) changes.push({ name, enable: true });
        if (wanted === 'off' && enabled) changes.push({ name, enable: false });
    }
    return changes;
}

async function applyMode(modeOrId) {
    const mode = typeof modeOrId === 'string' ? getMode(modeOrId) : modeOrId;
    if (!mode) return;
    if (applying) {
        toastr.info('A mode is already being applied.', 'Mode Switcher');
        return;
    }

    applying = true;
    try {
        if (mode.profileId || mode.profileName) await applyProfile(mode);
        if (mode.presetName) await applyPreset(mode);

        settings().activeModeId = mode.id;
        const changes = getExtensionChanges(mode);

        if (changes.length) {
            localStorage.setItem(PENDING_KEY, JSON.stringify({ name: mode.name, count: changes.length }));
            toastr.info(`Applying ${changes.length} extension change(s) and reloading…`, `Mode: ${mode.name}`);

            // SillyTavern's enable/disableExtension() saves ALL settings on every call,
            // which is slow with large settings. Only use them for extensions that
            // declare enable/disable hooks; flip the rest directly and save once.
            for (const change of changes) {
                const hooks = getExtensionManifest(change.name)?.hooks ?? {};
                const hasHook = change.enable ? !!hooks.enable : !!hooks.disable;
                if (hasHook) {
                    if (change.enable) await enableExtension(change.name, false);
                    else await disableExtension(change.name, false);
                } else if (change.enable) {
                    extension_settings.disabledExtensions = extension_settings.disabledExtensions.filter(x => x !== change.name);
                } else if (!extension_settings.disabledExtensions.includes(change.name)) {
                    extension_settings.disabledExtensions.push(change.name);
                }
            }
            await saveSettings();
            location.reload();
            return;
        }

        saveSettingsDebounced();
        toastr.success('Applied.', `Mode: ${mode.name}`);
    } catch (error) {
        console.error('[Mode Switcher] Failed to apply mode', error);
        toastr.error(String(error?.message ?? error), 'Mode Switcher');
    } finally {
        applying = false;
        renderQuickAccess();
    }
}

/* ------------------------------------------------------------------ */
/* Display helpers                                                     */
/* ------------------------------------------------------------------ */

const ICONS = [
    'fa-masks-theater', 'fa-feather', 'fa-pen-nib', 'fa-book-open', 'fa-scroll', 'fa-fire',
    'fa-heart', 'fa-face-grin-squint', 'fa-face-smile', 'fa-ghost', 'fa-dragon', 'fa-hat-wizard',
    'fa-shield-halved', 'fa-skull', 'fa-crown', 'fa-moon', 'fa-sun', 'fa-bolt',
    'fa-leaf', 'fa-mug-hot', 'fa-gamepad', 'fa-user-secret', 'fa-star', 'fa-wand-magic-sparkles',
];

function modeIcon(mode) {
    const icon = (mode?.icon || '').trim();
    if (!icon) return 'fa-solid fa-masks-theater';
    if (/\bfa-(solid|regular|brands)\b/.test(icon)) return icon;
    return `fa-solid ${icon.startsWith('fa-') ? icon : `fa-${icon}`}`;
}

function shortProfileName(name) {
    return String(name ?? '').replace(/^Custom:\s*/i, '');
}

function presetApiLabel(apiId) {
    return PRESET_APIS.find(a => a.id === apiId)?.label ?? apiId;
}

/** One line: "profile · preset" */
function describeSetup(mode) {
    const parts = [];
    if (mode.profileId || mode.profileName) {
        const profile = findProfile(mode);
        parts.push(profile ? shortProfileName(profile.name) : `${shortProfileName(mode.profileName) || 'Profile'} (missing)`);
    }
    if (mode.presetName) parts.push(mode.presetName);
    return parts.join(' · ') || 'Keeps your profile and preset';
}

/** What applying this mode would change from the current setup. */
function getModeDiff(mode) {
    const profile = findProfile(mode);
    const profileChange = !!profile && profile.id !== extension_settings.connectionManager?.selectedProfile;
    const api = mode.presetApi || presetApiForProfile(profile);
    let currentPreset = '';
    try { currentPreset = getPresetManager(api)?.getSelectedPresetName?.() ?? ''; } catch { /* ignore */ }
    const presetChange = !!mode.presetName && mode.presetName !== currentPreset;
    const changes = getExtensionChanges(mode);
    const on = changes.filter(c => c.enable).length;
    const off = changes.length - on;
    return { profileChange, presetChange, on, off, reload: changes.length > 0 };
}

function describeDiff(diff) {
    const bits = [];
    const what = [diff.profileChange && 'profile', diff.presetChange && 'preset'].filter(Boolean);
    if (what.length) bits.push(`switches the ${what.join(' and ')}`);
    const n = (count) => `${count} extension${count === 1 ? '' : 's'}`;
    if (diff.on && diff.off) bits.push(`turns ${n(diff.on)} on and ${diff.off} off`);
    else if (diff.on) bits.push(`turns ${n(diff.on)} on`);
    else if (diff.off) bits.push(`turns ${n(diff.off)} off`);
    if (!bits.length) return 'Matches your current setup.';
    const text = bits.join(', ') + (diff.reload ? ', then reloads once.' : '.');
    return text.charAt(0).toUpperCase() + text.slice(1);
}

function uniqueModeName(base) {
    let name = base;
    let i = 2;
    while (findModeByName(name)) name = `${base} ${i++}`;
    return name;
}

/* ------------------------------------------------------------------ */
/* Quick access: "Switch mode" in the wand menu opens a list           */
/* ------------------------------------------------------------------ */

// Remember the last real pointer press, so a list opened by another
// extension's button (e.g. a Yggdrasil rail shortcut) appears beside it.
let lastPointer = null;
document.addEventListener('pointerdown', (e) => {
    lastPointer = { target: e.target, time: performance.now() };
}, true);

function renderQuickAccess() {
    $('#ms_wand_container').remove();
    const active = getMode(settings().activeModeId);

    // The visible label must stay fixed ("Switch mode") so other extensions
    // that find wand entries by their text keep working. The active mode name
    // is drawn by CSS from data-active, which isn't part of the text.
    const item = $('<div id="ms_wand_item" class="list-group-item flex-container flexGap5 interactable" tabindex="0"></div>')
        .attr('title', active ? `Switch mode (now: ${active.name})` : 'Switch mode')
        .attr('data-active', active ? active.name : '')
        .append($('<div class="extensionsMenuExtensionButton fa-solid fa-masks-theater"></div>'))
        .append($('<span></span>').text('Switch mode'))
        .on('click', (e) => {
            e.stopPropagation();
            const anchor = pickAnchor(e);
            $('#extensionsMenu').hide();
            setTimeout(() => openModeList(anchor), 0);
        });

    $('#extensionsMenu').append($('<div id="ms_wand_container" class="extension_container"></div>').append(item));

    if ($('#ms_mode_list').length) renderModeListItems();
    renderCards();
}

function isShown(el) {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
}

/** Where to open the list: next to whatever the person actually clicked. */
function pickAnchor(e) {
    if (e.originalEvent?.isTrusted) {
        const wand = document.getElementById('extensionsMenuButton');
        return isShown(wand) ? wand : e.currentTarget;
    }
    // Opened programmatically (e.g. a rail shortcut): use the last press
    if (lastPointer && performance.now() - lastPointer.time < 2000) {
        const el = lastPointer.target instanceof Element ? lastPointer.target : null;
        const target = el?.closest('button, a, [role="button"], .menu_button, .interactable, [title]') ?? el;
        if (target && !target.closest('#extensionsMenu') && isShown(target)) return target;
    }
    return null; // centre on screen
}

function placeList(list, anchor) {
    const m = 8;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const w = list.outerWidth();
    const h = list.outerHeight();
    let left;
    let top;

    const rect = anchor && isShown(anchor) ? anchor.getBoundingClientRect() : null;
    if (!rect) {
        left = (vw - w) / 2;
        top = (vh - h) / 2;
    } else if (rect.left < 100 && rect.height < vh / 2) {
        // A rail on the left edge: open to its right
        left = rect.right + 6;
        top = rect.top;
    } else if (rect.right > vw - 100 && rect.height < vh / 2) {
        // A rail on the right edge: open to its left
        left = rect.left - w - 6;
        top = rect.top;
    } else {
        // Default: above the button, or below if there's no room
        left = rect.left;
        top = rect.top - h - 6;
        if (top < m) top = rect.bottom + 6;
    }

    left = Math.max(m, Math.min(left, vw - w - m));
    top = Math.max(m, Math.min(top, vh - h - m));
    list.css({ left: `${left}px`, top: `${top}px` });
}

function closeModeList() {
    $('#ms_mode_list').remove();
    $(document).off('.msModeList');
}

function renderModeListItems() {
    const list = $('#ms_mode_list').empty();
    const { modes, activeModeId } = settings();

    list.append($('<div class="ms_list_header"></div>').text('Switch mode'));

    if (!modes.length) {
        list.append($('<div class="ms_list_empty"></div>').text('You have no modes yet.'));
    }

    for (const mode of modes) {
        const isActive = mode.id === activeModeId;
        const diff = isActive ? null : getModeDiff(mode);
        const row = $('<div class="ms_list_item interactable" tabindex="0" role="menuitem"></div>')
            .toggleClass('ms_active', isActive)
            .attr('title', isActive ? 'Current mode. Click to apply it again.' : describeDiff(diff))
            .append($('<i class="ms_list_icon"></i>').addClass(modeIcon(mode)))
            .append($('<div class="ms_list_text"></div>')
                .append($('<div class="ms_list_name"></div>').text(mode.name))
                .append($('<div class="ms_list_sub"></div>').text(describeSetup(mode))))
            .append(isActive
                ? $('<i class="fa-solid fa-check ms_list_mark" title="Current mode"></i>')
                : diff.reload ? $('<i class="fa-solid fa-rotate ms_list_mark" title="Reloads the page"></i>') : '')
            .on('click', () => {
                closeModeList();
                applyMode(mode.id);
            });
        list.append(row);
    }

    list.append($('<div class="ms_list_footer interactable" tabindex="0" role="menuitem"></div>')
        .append('<i class="fa-solid fa-sliders"></i>')
        .append($('<span></span>').text(modes.length ? 'Manage modes' : 'Create a mode'))
        .on('click', () => {
            closeModeList();
            openManager();
        }));
}

function openModeList(anchor) {
    closeModeList();
    const list = $('<div id="ms_mode_list" role="menu"></div>');
    $('body').append(list);
    renderModeListItems();
    placeList(list, anchor);

    const focusable = () => list.find('.ms_list_item, .ms_list_footer');
    const start = list.find('.ms_list_item.ms_active').first();
    (start.length ? start : focusable().first()).trigger('focus');

    setTimeout(() => {
        $(document).on('pointerdown.msModeList', (e) => {
            if (!$(e.target).closest('#ms_mode_list').length) closeModeList();
        });
        $(document).on('keydown.msModeList', (e) => {
            if (e.key === 'Escape') {
                closeModeList();
                return;
            }
            const items = focusable().toArray();
            const index = items.indexOf(document.activeElement);
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                const next = e.key === 'ArrowDown' ? index + 1 : index - 1;
                items[(next + items.length) % items.length]?.focus();
            } else if ((e.key === 'Enter' || e.key === ' ') && index >= 0) {
                e.preventDefault();
                items[index].click();
            }
        });
    }, 0);
}

/** Opens the Extensions panel at the Mode Switcher section. */
function openManager() {
    const block = document.getElementById('rm_extensions_block');
    if (block && !block.classList.contains('openDrawer')) {
        $('#extensions-settings-button .drawer-toggle').trigger('click');
    }
    setTimeout(() => {
        const content = $('#ms_settings .inline-drawer-content');
        if (!content.is(':visible')) $('#ms_settings .inline-drawer-toggle').trigger('click');
        document.getElementById('ms_settings')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }, 350);
}

/* ------------------------------------------------------------------ */
/* Settings drawer: a list of mode cards                               */
/* ------------------------------------------------------------------ */

const DRAWER_HTML = `
<div id="ms_settings" class="mode-switcher-settings">
    <div class="inline-drawer">
        <div class="inline-drawer-toggle inline-drawer-header">
            <b>Mode Switcher</b>
            <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
        </div>
        <div class="inline-drawer-content">
            <div id="ms_cards"></div>
            <div id="ms_new" class="menu_button ms_new_button"><i class="fa-solid fa-plus"></i><span>New mode</span></div>
            <div class="ms_hint">Switch from the wand menu (Switch mode) or with <code>/mode name</code>. To add it to the Yggdrasil rail, point a rail button at the wand menu's "Switch mode".</div>
        </div>
    </div>
</div>`;

function renderCards() {
    const container = $('#ms_cards');
    if (!container.length) return;
    container.empty();
    const { modes, activeModeId } = settings();

    if (!modes.length) {
        container.append($('<div class="ms_empty"></div>')
            .append($('<b></b>').text('Create your first mode'))
            .append($('<div></div>').text('A mode remembers a connection profile, a preset and which extensions are on, and applies them all with one click.')));
        return;
    }

    for (const mode of modes) {
        const isActive = mode.id === activeModeId;
        const diff = getModeDiff(mode);
        const card = $('<div class="ms_card"></div>').toggleClass('ms_card_active', isActive);

        const head = $('<div class="ms_card_head"></div>')
            .append($('<i class="ms_card_icon"></i>').addClass(modeIcon(mode)))
            .append($('<span class="ms_card_name"></span>').text(mode.name));
        if (isActive) head.append($('<span class="ms_badge"></span>').text('Active'));
        card.append(head);

        card.append($('<div class="ms_card_line"></div>').text(describeSetup(mode)).attr('title', describeSetup(mode)));
        if (!isActive || diff.reload || diff.profileChange || diff.presetChange) {
            card.append($('<div class="ms_card_line ms_card_diff"></div>').text(describeDiff(diff)));
        }

        const actions = $('<div class="ms_card_actions"></div>');
        actions.append($('<div class="menu_button ms_apply"></div>')
            .append('<i class="fa-solid fa-play"></i>')
            .append($('<span></span>').text(isActive ? 'Re-apply' : 'Apply'))
            .on('click', () => applyMode(mode.id)));
        actions.append($('<div class="menu_button ms_icon_btn fa-solid fa-pen" title="Edit"></div>')
            .on('click', () => openEditor(mode.id)));
        actions.append($('<div class="menu_button ms_icon_btn fa-solid fa-copy" title="Duplicate"></div>')
            .on('click', () => duplicateMode(mode.id)));
        actions.append($('<div class="menu_button ms_icon_btn fa-solid fa-trash-can" title="Delete"></div>')
            .on('click', () => deleteMode(mode.id)));
        card.append(actions);

        container.append(card);
    }
}

function duplicateMode(id) {
    const source = getMode(id);
    if (!source) return;
    const copy = { ...structuredClone(source), id: uuidv4(), name: uniqueModeName(`${source.name} (copy)`) };
    settings().modes.splice(settings().modes.indexOf(source) + 1, 0, copy);
    saveSettingsDebounced();
    renderQuickAccess();
    openEditor(copy.id);
}

async function deleteMode(id) {
    const mode = getMode(id);
    if (!mode) return;
    const result = await callGenericPopup(`Delete the mode "${escapeHtml(mode.name)}"? This doesn't change your profiles, presets or extensions.`,
        POPUP_TYPE.CONFIRM, '', { okButton: 'Delete', cancelButton: 'Cancel' });
    if (result !== POPUP_RESULT.AFFIRMATIVE) return;
    settings().modes = settings().modes.filter(m => m.id !== id);
    if (settings().activeModeId === id) settings().activeModeId = null;
    saveSettingsDebounced();
    renderQuickAccess();
}

/* ------------------------------------------------------------------ */
/* Editor window                                                       */
/* ------------------------------------------------------------------ */

const EDITOR_HTML = `
<div class="ms_editor">
    <div class="ms_editor_title"></div>
    <div class="ms_field">
        <label>Name</label>
        <input type="text" class="text_pole ms_f_name" placeholder="Serious RP" maxlength="60">
    </div>
    <div class="ms_field">
        <label>Icon</label>
        <div class="ms_icons"></div>
        <input type="text" class="text_pole ms_f_icon_custom" placeholder="Any Font Awesome icon, like fa-cat">
    </div>
    <div class="ms_grid2">
        <div class="ms_field">
            <label>Connection profile</label>
            <select class="text_pole ms_f_profile"></select>
        </div>
        <div class="ms_field">
            <label class="ms_f_preset_label">Preset</label>
            <select class="text_pole ms_f_preset"></select>
        </div>
    </div>
    <div class="ms_field">
        <div class="ms_ext_head">
            <label>Extensions</label>
            <input type="search" class="text_pole ms_f_search" placeholder="Search extensions">
            <div class="ms_seg ms_f_view">
                <span data-view="set">In this mode</span>
                <span data-view="all">All</span>
            </div>
        </div>
        <div class="ms_ext_list"></div>
        <div class="ms_ext_tools">
            <span class="ms_link ms_f_copy" tabindex="0"><i class="fa-solid fa-camera"></i> Use my current setup</span>
            <span class="ms_link ms_f_clear" tabindex="0"><i class="fa-solid fa-eraser"></i> Leave all extensions alone</span>
        </div>
    </div>
    <div class="ms_summary"></div>
</div>`;

async function openEditor(modeId) {
    const original = modeId ? getMode(modeId) : null;
    const isNew = !original;
    const draft = original ? structuredClone(original) : newMode(uniqueModeName('New mode'));
    draft.extensions = draft.extensions || {};
    if (!draft.presetApi) draft.presetApi = presetApiForProfile(findProfile(draft));

    let dirty = false;
    let view = Object.keys(draft.extensions).length ? 'set' : 'all';
    let search = '';

    const root = $(EDITOR_HTML);
    const q = (sel) => root.find(sel);
    const touch = () => { dirty = true; renderSummary(); };

    q('.ms_editor_title').text(isNew ? 'New mode' : `Edit "${draft.name}"`);

    // Name
    q('.ms_f_name').val(draft.name).on('input', function () {
        draft.name = String(this.value);
        touch();
    });

    // Icon picker
    const customIcon = q('.ms_f_icon_custom');
    const isCustomIcon = () => !!draft.icon && !ICONS.includes(draft.icon);
    function renderIcons() {
        const box = q('.ms_icons').empty();
        const current = draft.icon || 'fa-masks-theater';
        for (const icon of ICONS) {
            box.append($('<div class="ms_icon_tile" tabindex="0"></div>')
                .attr('title', icon.replace(/^fa-/, '').replace(/-/g, ' '))
                .toggleClass('ms_selected', !isCustomIcon() && current === icon)
                .append($('<i></i>').addClass(`fa-solid ${icon}`))
                .on('click', () => {
                    draft.icon = icon === 'fa-masks-theater' ? '' : icon;
                    customIcon.hide().val('');
                    renderIcons();
                    touch();
                }));
        }
        box.append($('<div class="ms_icon_tile ms_icon_more" tabindex="0" title="Other icon"></div>')
            .toggleClass('ms_selected', isCustomIcon())
            .append(isCustomIcon() ? $('<i></i>').addClass(modeIcon(draft)) : $('<i class="fa-solid fa-ellipsis"></i>'))
            .on('click', () => customIcon.show().trigger('focus')));
    }
    customIcon.toggle(isCustomIcon()).val(isCustomIcon() ? draft.icon : '').on('input', function () {
        draft.icon = String(this.value).trim();
        renderIcons();
        touch();
    });
    renderIcons();

    // Profile + preset
    function renderProfile() {
        const select = q('.ms_f_profile').empty();
        select.append($('<option value=""></option>').text("Don't change"));
        const profiles = [...getProfiles()].sort((a, b) => a.name.localeCompare(b.name));
        for (const p of profiles) select.append($('<option></option>').val(p.id).text(shortProfileName(p.name)).attr('title', p.name));
        if ((draft.profileId || draft.profileName) && !findProfile(draft)) {
            select.append($('<option></option>').val(draft.profileId).text(`${shortProfileName(draft.profileName)} (missing)`));
        }
        select.val(findProfile(draft)?.id ?? draft.profileId ?? '');
    }
    function renderPreset() {
        const profile = findProfile(draft);
        q('.ms_f_preset_label').text(`Preset (${presetApiLabel(draft.presetApi)})`);
        const select = q('.ms_f_preset').empty();
        select.append($('<option value=""></option>').text(profile ? "Keep the profile's preset" : "Don't change"));
        const names = [...new Set(getPresetManager(draft.presetApi)?.getAllPresets() ?? [])];
        for (const name of names) select.append($('<option></option>').val(name).text(name));
        if (draft.presetName && !names.includes(draft.presetName)) {
            select.append($('<option></option>').val(draft.presetName).text(`${draft.presetName} (missing)`));
        }
        select.val(draft.presetName || '');
    }
    q('.ms_f_profile').on('change', function () {
        const profile = getProfiles().find(p => p.id === this.value);
        draft.profileId = profile?.id ?? '';
        draft.profileName = profile?.name ?? '';
        const api = profile ? presetApiForProfile(profile) : currentPresetApi();
        if (api !== draft.presetApi) {
            draft.presetApi = api;
            const names = getPresetManager(api)?.getAllPresets() ?? [];
            if (!names.includes(draft.presetName)) draft.presetName = '';
        }
        renderPreset();
        touch();
    });
    q('.ms_f_preset').on('change', function () {
        draft.presetName = String(this.value);
        touch();
    });
    renderProfile();
    renderPreset();

    // Extensions
    function setRowState(row, value) {
        row.find('.ms_seg span').removeClass('ms_on ms_off ms_leave');
        const cls = value === 'on' ? 'ms_on' : value === 'off' ? 'ms_off' : 'ms_leave';
        row.find(`.ms_seg span[data-value="${value}"]`).addClass(cls);
        row.toggleClass('ms_ext_set', !!value);
    }
    function renderExtensions() {
        const list = q('.ms_ext_list').empty();
        q('.ms_f_view span').removeClass('ms_leave').filter(`[data-view="${view}"]`).addClass('ms_leave');
        const query = search.toLowerCase();
        const all = getToggleableExtensions().filter(ext => {
            if (view === 'set' && !draft.extensions[ext.name]) return false;
            return !query || ext.displayName.toLowerCase().includes(query) || ext.name.toLowerCase().includes(query);
        });

        if (!all.length) {
            list.append($('<div class="ms_ext_empty"></div>').text(view === 'set' && !query
                ? "This mode doesn't turn any extensions on or off. Choose All to pick some."
                : 'No extensions match.'));
            return;
        }

        let lastGroup = null;
        for (const ext of all) {
            const group = ext.thirdParty ? 'Your extensions' : 'Built-in';
            if (group !== lastGroup) {
                list.append($('<div class="ms_ext_group"></div>').text(group));
                lastGroup = group;
            }
            const enabled = isExtensionEnabled(ext.name);
            const row = $('<div class="ms_ext_row"></div>');
            row.append($('<div class="ms_ext_name"></div>')
                .attr('title', `${ext.name} (${enabled ? 'on' : 'off'} now)`)
                .append($('<span class="ms_dot"></span>').toggleClass('ms_dot_on', enabled))
                .append($('<span></span>').text(ext.displayName)));
            const seg = $('<div class="ms_seg"></div>');
            for (const [value, label, title] of [['on', 'On', 'Turn on'], ['', '–', "Leave as it is"], ['off', 'Off', 'Turn off']]) {
                seg.append($('<span tabindex="0"></span>').attr('data-value', value).attr('title', title).text(label)
                    .on('click keydown', (e) => {
                        if (e.type === 'keydown' && e.key !== 'Enter' && e.key !== ' ') return;
                        e.preventDefault();
                        if (value) draft.extensions[ext.name] = value;
                        else delete draft.extensions[ext.name];
                        setRowState(row, value);
                        touch();
                    }));
            }
            row.append(seg);
            setRowState(row, draft.extensions[ext.name] ?? '');
            list.append(row);
        }
    }
    q('.ms_f_view span').on('click', function () {
        view = $(this).data('view');
        renderExtensions();
    });
    q('.ms_f_search').on('input', function () {
        search = String(this.value);
        renderExtensions();
    });
    q('.ms_f_copy').on('click', () => {
        const profileId = extension_settings.connectionManager?.selectedProfile;
        const profile = getProfiles().find(p => p.id === profileId);
        draft.profileId = profile?.id ?? '';
        draft.profileName = profile?.name ?? '';
        draft.presetApi = profile ? presetApiForProfile(profile) : currentPresetApi();
        draft.presetName = getPresetManager(draft.presetApi)?.getSelectedPresetName() ?? '';
        draft.extensions = {};
        for (const ext of getToggleableExtensions()) draft.extensions[ext.name] = isExtensionEnabled(ext.name) ? 'on' : 'off';
        view = 'set';
        renderProfile();
        renderPreset();
        renderExtensions();
        touch();
        toastr.info('Filled in from your current profile, preset and extensions.', 'Mode Switcher');
    });
    q('.ms_f_clear').on('click', () => {
        draft.extensions = {};
        renderExtensions();
        touch();
    });
    renderExtensions();

    // Live summary of what applying would do
    function renderSummary() {
        const diff = getModeDiff(draft);
        q('.ms_summary')
            .toggleClass('ms_summary_reload', diff.reload)
            .empty()
            .append($('<i class="fa-solid"></i>').addClass(diff.reload ? 'fa-rotate' : 'fa-circle-info'))
            .append($('<span></span>').text(`From your current setup, applying this ${describeDiff(diff).replace(/^./, c => c.toLowerCase())}`));
    }
    renderSummary();

    const popup = new Popup(root, POPUP_TYPE.TEXT, '', {
        wider: true,
        allowVerticalScrolling: true,
        leftAlign: true,
        okButton: 'Save',
        cancelButton: 'Cancel',
        customButtons: [{ text: 'Save and apply', result: POPUP_RESULT.CUSTOM1, classes: ['ms_save_apply'] }],
        onClosing: async (p) => {
            const saving = p.result === POPUP_RESULT.AFFIRMATIVE || p.result === POPUP_RESULT.CUSTOM1;
            if (saving) {
                const name = draft.name.trim();
                if (!name) {
                    toastr.warning('Enter a name for this mode.', 'Mode Switcher');
                    return false;
                }
                const clash = settings().modes.find(m => m.id !== draft.id && m.name.toLowerCase() === name.toLowerCase());
                if (clash) {
                    toastr.warning('Another mode already has that name.', 'Mode Switcher');
                    return false;
                }
                return true;
            }
            if (!dirty) return true;
            const answer = await callGenericPopup('Discard your changes to this mode?', POPUP_TYPE.CONFIRM, '',
                { okButton: 'Discard', cancelButton: 'Keep editing' });
            return answer === POPUP_RESULT.AFFIRMATIVE;
        },
    });

    const result = await popup.show();
    if (result !== POPUP_RESULT.AFFIRMATIVE && result !== POPUP_RESULT.CUSTOM1) return;

    draft.name = draft.name.trim();
    const modes = settings().modes;
    const index = modes.findIndex(m => m.id === draft.id);
    if (index >= 0) modes[index] = draft;
    else modes.push(draft);
    saveSettingsDebounced();
    renderQuickAccess();

    if (result === POPUP_RESULT.CUSTOM1) await applyMode(draft.id);
    else toastr.success(`Saved "${draft.name}".`, 'Mode Switcher');
}

/* ------------------------------------------------------------------ */
/* Slash commands                                                      */
/* ------------------------------------------------------------------ */

function registerSlashCommands() {
    const modesProvider = () => settings().modes.map(m => new SlashCommandEnumValue(m.name, describeSetup(m), 'name', '🎭'));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'mode',
        helpString: 'Apply a Mode Switcher mode (profile + preset + extensions). With no argument, returns the active mode name.',
        returns: 'name of the active mode',
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({
                description: 'Mode name',
                typeList: [ARGUMENT_TYPE.STRING],
                enumProvider: modesProvider,
                isRequired: false,
            }),
        ],
        callback: async (_args, value) => {
            if (!value || typeof value !== 'string') {
                return getMode(settings().activeModeId)?.name ?? '';
            }
            const mode = findModeByName(value);
            if (!mode) {
                toastr.warning(`Mode "${value}" not found.`, 'Mode Switcher');
                return '';
            }
            await applyMode(mode);
            return mode.name;
        },
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'mode-list',
        helpString: 'Returns a JSON list of Mode Switcher mode names.',
        returns: 'JSON array of mode names',
        callback: async () => JSON.stringify(settings().modes.map(m => m.name)),
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'mode-menu',
        helpString: 'Opens the Mode Switcher list of modes.',
        callback: async () => {
            openModeList(null);
            return '';
        },
    }));
}

/* ------------------------------------------------------------------ */
/* Init                                                                */
/* ------------------------------------------------------------------ */

jQuery(async () => {
    loadSettings();
    delete settings().editingModeId;

    $('#extensions_settings2').append(DRAWER_HTML);
    $('#ms_new').on('click', () => openEditor(null));
    $('#ms_settings .inline-drawer-toggle').on('click', () => setTimeout(renderCards, 0));
    registerSlashCommands();

    // Keep cards and the list current when profiles or presets change
    const refresh = () => {
        renderCards();
        if ($('#ms_mode_list').length) renderModeListItems();
    };
    for (const evt of [
        event_types.CONNECTION_PROFILE_LOADED,
        event_types.CONNECTION_PROFILE_CREATED,
        event_types.CONNECTION_PROFILE_DELETED,
        event_types.CONNECTION_PROFILE_UPDATED,
        event_types.PRESET_CHANGED,
        event_types.PRESET_DELETED,
        event_types.PRESET_RENAMED,
        event_types.OAI_PRESET_CHANGED_AFTER,
    ]) {
        if (evt) eventSource.on(evt, refresh);
    }

    eventSource.on(event_types.APP_READY, () => {
        renderQuickAccess();
        const pending = localStorage.getItem(PENDING_KEY);
        if (pending) {
            localStorage.removeItem(PENDING_KEY);
            try {
                const { name } = JSON.parse(pending);
                toastr.success('Applied (extensions reloaded).', `Mode: ${name}`);
            } catch { /* ignore */ }
        }
    });
    renderQuickAccess();
});
