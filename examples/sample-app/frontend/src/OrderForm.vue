<script setup lang="ts">
import { computed, ref } from 'vue';
import { quantityError } from './quantity';

const props = defineProps<{ stock: number }>();
const quantity = ref(1);
const error = computed(() => quantityError(quantity.value, props.stock));
</script>

<template>
  <input v-model.number="quantity" type="number" />
  <p v-if="error" role="alert">{{ error }}</p>
  <button v-else>注文する</button>
</template>
