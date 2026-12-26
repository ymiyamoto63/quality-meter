package com.example.order;

import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
class OrderController {
    private final OrderPolicy policy;

    OrderController(OrderPolicy policy) {
        this.policy = policy;
    }

    @GetMapping("/orders/check")
    boolean check(@RequestParam int quantity, @RequestParam int stock) {
        return policy.canOrder(quantity, stock);
    }
}
