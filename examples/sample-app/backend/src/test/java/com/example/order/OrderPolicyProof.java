package com.example.order;

/** JBMC で証明する性質。引数には、あり得るすべての値が入る。 */
final class OrderPolicyProof {
    private OrderPolicyProof() {}

    static void neverSellsMoreThanStock(int quantity, int stock) {
        if (new OrderPolicy().canOrder(quantity, stock)) {
            assert quantity >= 1 && quantity <= stock;
        }
    }

    /** 注文を認める入力があることを示すため、必ず失敗する。 */
    static void someOrderIsAccepted(int quantity, int stock) {
        if (new OrderPolicy().canOrder(quantity, stock)) {
            assert false;
        }
    }
}
