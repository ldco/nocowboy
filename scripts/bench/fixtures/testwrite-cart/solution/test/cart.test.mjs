import { expect, test } from "bun:test"
import { createCart } from "../src/cart.mjs"

test("a new cart is empty", () => {
  const cart = createCart()
  expect(cart.total()).toBe(0)
  expect(cart.count()).toBe(0)
})

test("add defaults the quantity to one", () => {
  const cart = createCart()
  cart.add("apple", 100)
  expect(cart.total()).toBe(100)
  expect(cart.count()).toBe(1)
})

test("total multiplies price by quantity", () => {
  const cart = createCart()
  cart.add("apple", 100, 3)
  expect(cart.total()).toBe(300)
  expect(cart.count()).toBe(3)
})

test("total sums every line", () => {
  const cart = createCart()
  cart.add("apple", 100, 2)
  cart.add("pear", 250, 1)
  expect(cart.total()).toBe(450)
  expect(cart.count()).toBe(3)
})

test("repeat skus stay separate lines", () => {
  const cart = createCart()
  cart.add("apple", 100, 1)
  cart.add("apple", 100, 1)
  expect(cart.count()).toBe(2)
  expect(cart.total()).toBe(200)
})

test("remove drops the first matching line and reports true", () => {
  const cart = createCart()
  cart.add("apple", 100, 1)
  cart.add("pear", 250, 1)
  expect(cart.remove("apple")).toBe(true)
  expect(cart.count()).toBe(1)
  expect(cart.total()).toBe(250)
})

test("remove reports false when the sku is absent", () => {
  const cart = createCart()
  expect(cart.remove("missing")).toBe(false)
  expect(cart.count()).toBe(0)
})

test("clear empties the cart", () => {
  const cart = createCart()
  cart.add("apple", 100, 2)
  cart.clear()
  expect(cart.total()).toBe(0)
  expect(cart.count()).toBe(0)
})
