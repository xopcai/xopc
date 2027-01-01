package ai.xopc.mobile.ui.main

import java.lang.reflect.Modifier
import org.junit.Assert.assertTrue
import org.junit.Test

class MainScreenDexTest {
  @Test fun generatedScreenCallsFitDexInvokeRange() {
    // Compose adds a composer and mask parameters that are invisible in Kotlin source.
    val screen = Class.forName("ai.xopc.mobile.ui.main.MainScreenKt", false, javaClass.classLoader)
    val methods = screen.declaredMethods
    assertTrue(methods.any { it.name == "MainContent" })
    for (method in methods) {
      val receiver = if (Modifier.isStatic(method.modifiers)) 0 else 1
      val registers = receiver + method.parameterCount + method.parameterTypes.count {
        it == Long::class.javaPrimitiveType || it == Double::class.javaPrimitiveType
      }
      assertTrue("${method.name} requires $registers DEX argument registers", registers <= 255)
    }
  }
}
