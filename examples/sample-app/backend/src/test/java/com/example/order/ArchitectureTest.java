package com.example.order;

import static com.tngtech.archunit.lang.syntax.ArchRuleDefinition.noClasses;

import com.tngtech.archunit.junit.AnalyzeClasses;
import com.tngtech.archunit.junit.ArchTest;
import com.tngtech.archunit.lang.ArchRule;

@AnalyzeClasses(packages = "com.example")
class ArchitectureTest {
    @ArchTest
    static final ArchRule 業務ルールは画面の入口に依存しない =
        noClasses().that().haveSimpleNameEndingWith("Policy")
            .should().dependOnClassesThat().haveSimpleNameEndingWith("Controller");
}
