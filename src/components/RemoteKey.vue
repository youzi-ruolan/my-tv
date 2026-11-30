<script setup lang="ts">
import Icon from './Icon.vue'
import { keyLabels, type Key } from '../../packages/protocol-core'
const props = defineProps<{
  code: Key
  icon?: string
  label?: string
  disabled?: boolean
  variant?: 'direction' | 'confirm' | 'power' | 'rocker' | 'round' | 'flat'
  latched?: 'on' | 'off'
  repeatable?: boolean
}>()
const emit = defineEmits<{ send: [key: Key]; hold: [key: Key]; release: [] }>()

function beginHold() {
  if (props.repeatable && !props.disabled) emit('hold', props.code)
}
function endHold() {
  if (props.repeatable) emit('release')
}
function touchStart() {
  // #ifdef MP-WEIXIN
  beginHold()
  // #endif
}
function touchEnd() {
  // #ifdef MP-WEIXIN
  endHold()
  // #endif
}
</script>

<template>
  <button role="button" :tabindex="disabled ? -1 : 0" class="remote-key"
    :class="[variant && 'remote-key-' + variant, { 'remote-key-latched': latched === 'on' }]"
    :disabled="disabled" :aria-disabled="Boolean(disabled)" :aria-pressed="latched && latched === 'on'"
    :aria-label="keyLabels[code]" hover-class="remote-key-pressed" :hover-start-time="0" :hover-stay-time="90"
    @click="emit('send', code)" @touchstart="touchStart" @touchend="touchEnd" @touchcancel="touchEnd"
    @pointerdown="beginHold" @pointerup="endHold" @pointercancel="endHold" @pointerleave="endHold">
    <Icon v-if="icon" :name="icon" :size="variant === 'direction' ? 23 : 20"
      :tint="variant === 'power' ? 'var(--remote-power-icon, none)' : 'var(--remote-icon, none)'" />
    <text v-if="label" class="remote-key-label">{{ label }}</text>
  </button>
</template>

<style scoped>
.remote-key {
  display: flex;
  position: relative;
  align-items: center;
  justify-content: center;
  gap: 5px;
  box-sizing: border-box;
  width: 100%;
  height: 46px;
  margin: 0;
  padding: 0 6px;
  border: 1px solid var(--remote-key-line, #dce7df);
  border-radius: 12px;
  background: linear-gradient(180deg, var(--remote-key-top, #fff), var(--remote-key-fill, #f2f7f3));
  color: var(--text, #14281f);
  box-shadow: inset 0 1px 0 var(--remote-key-top, #fff),
    0 2px 0 var(--remote-key-edge, #cfdfd4), 0 4px 7px rgba(23,57,39,.15);
  font-size: 13px;
  font-weight: 700;
  line-height: 1;
  white-space: nowrap;
  touch-action: manipulation;
  user-select: none;
  transition: transform .1s ease, background-color .1s ease;
}
.remote-key::after { border: 0; }
.remote-key:focus-visible { outline: 2px solid var(--outline, #91b9a0); outline-offset: 2px; }
.remote-key-direction, .remote-key-confirm {
  min-height: 0;
  border: 0;
  border-radius: 50%;
}
.remote-key-direction {
  --direction-fill: var(--remote-key-top, #fff);
  width: 64px;
  height: 64px;
}
.remote-key-confirm {
  width: 70px;
  height: 70px;
  background: radial-gradient(ellipse at 36% 22%, var(--remote-confirm-top, #2f875d), var(--remote-confirm, #196743) 72%);
  color: #fff;
  box-shadow: inset 0 1px 2px rgba(255,255,255,.35), inset 0 -2px 2px rgba(10,42,28,.23),
    0 4px 0 var(--remote-confirm-edge, #144c33), 0 8px 11px rgba(20,76,51,.32);
}
.remote-key-confirm .remote-key-label { font-size: 17px; letter-spacing: .04em; }
.remote-key-power {
  width: 46px;
  padding: 0;
  border-radius: 50%;
  border-color: var(--remote-power-line, #f1d4cd);
  background: radial-gradient(circle at 40% 29%, var(--remote-power-top, #fff6f3), var(--power, #ffedeb) 72%);
  box-shadow: inset 0 1px 2px rgba(255,255,255,.4), inset 0 -2px 0 var(--remote-power-line, #f1d4cd),
    0 2px 0 var(--remote-power-line, #f1d4cd), 0 4px 9px var(--remote-power-glow, rgba(196,67,62,.3));
}
.remote-key-round { width: 46px; padding: 0; border-radius: 50%; }
.remote-key-rocker, .remote-key-flat { height: 44px; background: transparent; border: 0; box-shadow: none; }
.remote-key-rocker { border-radius: 22px; }
.remote-key-latched { background: var(--selected, #def1e3); }
.remote-key-pressed, .remote-key:active {
  transform: translateY(1px);
  background: var(--selected, #def1e3);
  box-shadow: inset 0 1px 3px rgba(23,57,39,.18);
}
.remote-key-direction, .remote-key-direction.remote-key-pressed, .remote-key-direction:active {
  background:
    radial-gradient(circle at center, var(--direction-fill) 5px, var(--remote-key-edge, #cfdfd4) 15px, transparent 16px),
    radial-gradient(circle at center, rgba(23,57,39,.23) 14px, transparent 20px);
  box-shadow: none;
}
.remote-key-direction.remote-key-pressed, .remote-key-direction:active {
  --direction-fill: var(--selected, #def1e3);
  transform: scale(.96);
}
.remote-key-power.remote-key-pressed, .remote-key-power:active {
  background: var(--power, #ffedeb);
  box-shadow: inset 0 2px 4px var(--remote-power-line, #f1d4cd);
}
.remote-key-confirm.remote-key-pressed, .remote-key-confirm:active {
  transform: translateY(2px) scale(.96);
  background: var(--remote-confirm-edge, #144c33);
  box-shadow: 0 1px 0 var(--remote-confirm-edge, #144c33);
}
.remote-key[disabled] { opacity: .45; }
</style>
