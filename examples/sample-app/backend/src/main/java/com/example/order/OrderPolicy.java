package com.example.order;

import org.springframework.stereotype.Component;

@Component
public class OrderPolicy {
    public boolean canOrder(int quantity, int stock) {
        return quantity > 0 && quantity <= stock;
    }
}
