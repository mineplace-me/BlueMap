<template>
  <div class="position-input">
    <NumberInput label="x" :value="controls.position.x" @input="controls.position.x = $event" />
    <NumberInput label="y" :value="controls.position.y" @input="controls.position.y = $event" v-if="appState.controls.state === 'free'" />
    <NumberInput label="z" :value="controls.position.z" @input="controls.position.z = $event" />
  </div>
</template>

<script>
  import NumberInput from "./NumberInput.vue";

  export default {
    name: "PositionInput",
    components: {
      NumberInput
    },
    data() {
      return {
        controls: this.$bluemap.mapViewer.controlsManager.data,
        appState: this.$bluemap.appState
      }
    }
  }
</script>

<style lang="scss">
  .position-input {
    display: flex;
    user-select: none;

    > * {
      width: 100%;

      &:not(:first-child) {
        border-left: solid 1px var(--theme-bg-light);
      }
    }
  }
</style>