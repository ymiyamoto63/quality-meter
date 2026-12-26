package com.example.order;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

class OrderPolicyTest {
    private final OrderPolicy policy = new OrderPolicy();

    @Test
    void 在庫の範囲内だけ注文できる() {
        assertThat(policy.canOrder(1, 5)).isTrue();
        assertThat(policy.canOrder(5, 5)).isTrue();
        assertThat(policy.canOrder(6, 5)).isFalse();
        assertThat(policy.canOrder(0, 5)).isFalse();
    }
}
