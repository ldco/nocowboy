@RestController
public class UserController {
  @PostMapping("/users")
  public ResponseEntity<?> create(@RequestBody String body) {
    return null;
  }
}
