import { createApp } from 'vue';
import OrderForm from './OrderForm.vue';

createApp(OrderForm, { stock: 5 }).mount('#app');
