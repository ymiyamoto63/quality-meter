package com.example.order;

import org.junit.jupiter.api.Test;
import org.springframework.modulith.core.ApplicationModules;

class ModuleArchitectureTest {
    @Test
    void モジュールの循環と内部への参照がない() {
        ApplicationModules.of(SampleApplication.class).verify();
    }
}
