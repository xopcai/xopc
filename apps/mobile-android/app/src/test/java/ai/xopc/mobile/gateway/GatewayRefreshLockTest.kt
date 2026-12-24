package ai.xopc.mobile.gateway

import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class GatewayRefreshLockTest {
  @Test fun sameGatewayShareOneRefreshLockAndDifferentGatewaysDoNot() {
    assertSame(GatewaySession.refreshLockFor("gw-a"), GatewaySession.refreshLockFor("gw-a"))
    assertNotSame(GatewaySession.refreshLockFor("gw-a"), GatewaySession.refreshLockFor("gw-b"))
  }

  @Test fun refreshCriticalSectionsOfOneGatewayNeverOverlap() {
    val pool = Executors.newFixedThreadPool(8)
    val inside = AtomicInteger()
    val maxInside = AtomicInteger()
    val done = CountDownLatch(8)
    repeat(8) {
      pool.execute {
        synchronized(GatewaySession.refreshLockFor("gw-serial")) {
          val now = inside.incrementAndGet()
          maxInside.updateAndGet { maxOf(it, now) }
          Thread.sleep(5)
          inside.decrementAndGet()
        }
        done.countDown()
      }
    }
    assertTrue(done.await(10, TimeUnit.SECONDS))
    pool.shutdownNow()
    assertEquals(1, maxInside.get())
  }

  @Test fun routeEvaluationGateInvalidationIsIndependentAndThreadSafe() {
    val gate = RouteEvaluationGate()
    val ticket = gate.begin(recovering = false)
    assertTrue(ticket != null && gate.isCurrent(ticket))
    assertEquals(null, gate.begin(recovering = false))
    gate.invalidate()
    assertTrue(!gate.isCurrent(ticket!!))
    val next = gate.begin(recovering = false)
    assertTrue(next != null && gate.isCurrent(next))
    gate.finish(next!!)
    assertTrue(!gate.isCurrent(next))
  }
}
